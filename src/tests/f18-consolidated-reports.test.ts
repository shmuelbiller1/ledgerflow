import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChartAccount, Transaction } from '../types';
import {
  buildConsolidatedStatement,
  companyTransactions,
  analyzeIntercompanyPairs,
  ELIMINATED_LINE_LABEL,
  type ConsolidationCompany,
} from '../areas/reporting/domain/consolidation';
import { computeBalanceSheet } from '../server/reports/computeReports';
import { DATA_CHECKS, runDataChecks } from '../lib/dataChecks';
import { buildCloseChecklist } from '../lib/closeChecklist';

const companies: ConsolidationCompany[] = [
  { id: 'alder', name: 'Alder Studio' },
  { id: 'birch', name: 'Birch Workshop' },
];

const accounts: ChartAccount[] = [
  { id: 'cashA', uid: 'u', workspaceId: 'ws', code: '1010', name: 'River Cash', type: 'asset', balanceCents: 0 },
  { id: 'cashB', uid: 'u', workspaceId: 'ws', code: '1020', name: 'Brook Cash', type: 'asset', balanceCents: 0 },
  { id: 'dueFrom', uid: 'u', workspaceId: 'ws', code: '1300', name: 'Due from Brook', type: 'asset', balanceCents: 0, intercompany: { side: 'due-from', company: 'alder', partnerCompany: 'birch' } },
  { id: 'dueTo', uid: 'u', workspaceId: 'ws', code: '2300', name: 'Due to Alder', type: 'liability', balanceCents: 0, intercompany: { side: 'due-to', company: 'birch', partnerCompany: 'alder' } },
  { id: 'capitalA', uid: 'u', workspaceId: 'ws', code: '3100', name: 'Alder Capital', type: 'equity', balanceCents: 0 },
  { id: 'capitalB', uid: 'u', workspaceId: 'ws', code: '3200', name: 'Birch Capital', type: 'equity', balanceCents: 0 },
];

function line(accountId: string, amountCents: number, company: string) {
  return { accountId, amountCents, baseAmountCents: amountCents, dimensions: { world: company } };
}

function tx(id: string, date: string, lines: ReturnType<typeof line>[]): Transaction {
  return { id, date, description: id, status: 'completed', currency: 'USD', lines } as unknown as Transaction;
}

function books(options: { dueToAmount?: number; unbalanced?: boolean } = {}): Transaction[] {
  const dueToAmount = options.dueToAmount ?? 20000;
  const rows = [
    tx('capital-a', '2026-01-01', [line('cashA', 100000, 'alder'), line('capitalA', -100000, 'alder')]),
    tx('capital-b', '2026-01-01', [line('cashB', 50000, 'birch'), line('capitalB', -50000, 'birch')]),
    tx('loan-out', '2026-01-05', [line('dueFrom', 20000, 'alder'), line('cashA', -20000, 'alder')]),
    tx('loan-in', '2026-01-05', [line('cashB', dueToAmount, 'birch'), line('dueTo', -dueToAmount, 'birch')]),
  ];
  if (options.unbalanced) rows.push(tx('one-sided', '2026-01-10', [line('cashA', 5000, 'alder')]));
  return rows;
}

const at = '2026-12-31';

test('F-18 consolidated totals add the selected companies line by line, each in its own currency', () => {
  const statement = buildConsolidatedStatement({
    kind: 'balance-sheet', accounts, transactions: books(), companies, currency: 'USD', endDate: at,
  });
  assert.equal(statement.totals.totalAssets.gross, 170000);
  assert.equal(statement.totals.totalAssets.byCompany.alder, 100000);
  assert.equal(statement.totals.totalAssets.byCompany.birch, 70000);
  assert.equal(statement.totals.totalLiabilities.gross, 20000);
  assert.equal(statement.totals.totalEquity.gross, 150000);
  assert.equal(statement.currency, 'USD');
  assert.deepEqual(statement.companies.map(c => c.id), ['alder', 'birch']);
  const cashA = statement.lines.find(l => l.id === 'cashA')!;
  const cashB = statement.lines.find(l => l.id === 'cashB')!;
  assert.equal(cashA.byCompany.alder, 80000);
  assert.equal(cashA.byCompany.birch, 0);
  assert.equal(cashB.byCompany.birch, 70000);
});

test('F-18 a matched due-to/from pair cancels and shows on its own Eliminated between companies line', () => {
  const statement = buildConsolidatedStatement({
    kind: 'balance-sheet', accounts, transactions: books(), companies, currency: 'USD', endDate: at,
  });
  assert.equal(statement.pairs.length, 1);
  assert.equal(statement.pairs[0].matchedCents, 20000);
  assert.equal(statement.pairs[0].withinTolerance, true);
  assert.equal(statement.eliminationLine.label, ELIMINATED_LINE_LABEL);
  assert.equal(statement.eliminationLine.amountCents, 20000);
  const dueFrom = statement.lines.find(l => l.id === 'dueFrom')!;
  const dueTo = statement.lines.find(l => l.id === 'dueTo')!;
  assert.equal(dueFrom.gross, 20000);
  assert.equal(dueFrom.elimination, 20000);
  assert.equal(dueFrom.consolidated, 0);
  assert.equal(dueTo.gross, 20000);
  assert.equal(dueTo.elimination, 20000);
  assert.equal(dueTo.consolidated, 0);
  assert.equal(statement.totals.totalAssets.consolidated, 150000);
  assert.equal(statement.totals.totalLiabilities.consolidated, 0);
  assert.equal(statement.mismatches.length, 0);
});

test('F-18 an unmatched pair is reported, not hidden, and flags health check and checklist warnings', () => {
  const transactions = books({ dueToAmount: 15000 });
  const statement = buildConsolidatedStatement({
    kind: 'balance-sheet', accounts, transactions, companies, currency: 'USD', endDate: at,
  });
  const pair = statement.pairs[0];
  assert.equal(pair.dueFromCents, 20000);
  assert.equal(pair.dueToCents, 15000);
  assert.equal(pair.differenceCents, 5000);
  assert.equal(pair.withinTolerance, false);
  assert.equal(pair.matchedCents, 15000);
  assert.equal(statement.mismatches.length, 1);
  assert.equal(statement.eliminationLine.amountCents, 15000);
  const dueFrom = statement.lines.find(l => l.id === 'dueFrom')!;
  assert.equal(dueFrom.consolidated, 5000, 'the unmatched excess stays in the statement');

  const check = DATA_CHECKS.find(c => c.id === 'intercompany-mismatch')!;
  const findings = runDataChecks({
    accounts, transactions, invoices: [], bills: [], recurring: [], today: '2026-12-31', baseCurrency: 'USD',
  }, [check]).filter(f => f.checkId === 'intercompany-mismatch');
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, 'low');

  const items = buildCloseChecklist({
    month: '2026-12', baseCurrency: 'USD', transactions,
    bankLines: [], invoices: [], bills: [],
    intercompany: analyzeIntercompanyPairs({ accounts, transactions, currency: 'USD', companies, endDate: at }),
  });
  const item = items.find(i => i.id === 'intercompany');
  assert.ok(item, 'the checklist flags the mismatched pair');
  assert.equal(item.status, 'attention');
  assert.notEqual(item.status, 'blocker');
  assert.match(item.detail, /Alder Studio/);
  assert.match(item.detail, /Birch Workshop/);
});

test('F-18 the balance check after elimination reports a difference in its currency and the mismatched pairs', () => {
  const balanced = buildConsolidatedStatement({
    kind: 'balance-sheet', accounts, transactions: books(), companies, currency: 'EUR', endDate: at,
  });
  assert.equal(balanced.balanceCheck!.balanced, true);
  assert.equal(balanced.balanceCheck!.differenceCents, 0);
  assert.equal(balanced.balanceCheck!.currency, 'EUR');

  const broken = buildConsolidatedStatement({
    kind: 'balance-sheet', accounts, transactions: books({ dueToAmount: 15000, unbalanced: true }), companies, currency: 'EUR', endDate: at,
  });
  const check = broken.balanceCheck!;
  assert.equal(check.balanced, false);
  assert.equal(check.differenceCents, 5000);
  assert.equal(check.currency, 'EUR');
  assert.equal(check.mismatchedPairs.length, 1);
  assert.equal(check.mismatchedPairs[0].companyAName, 'Alder Studio');
  assert.equal(check.mismatchedPairs[0].companyBName, 'Birch Workshop');
  assert.equal(broken.totals.totalAssets.consolidated - broken.totals.totalLiabilities.consolidated - broken.totals.totalEquity.consolidated - broken.totals.netIncome.consolidated, 5000);
});

test('F-18 a per-company view is unchanged: the company column equals its own existing report and all-company equals the gross', () => {
  const transactions = books();
  const statement = buildConsolidatedStatement({
    kind: 'balance-sheet', accounts, transactions, companies, currency: 'USD', endDate: at,
  });
  const alder = companyTransactions(transactions, 'alder');
  const alderSheet = computeBalanceSheet(accounts, alder, at, undefined, 'USD');
  assert.equal(statement.lines.find(l => l.id === 'cashA')!.byCompany.alder, alderSheet.assets.cashA);
  assert.equal(statement.lines.find(l => l.id === 'dueFrom')!.byCompany.alder, alderSheet.assets.dueFrom);
  assert.equal(statement.lines.find(l => l.id === 'capitalA')!.byCompany.alder, alderSheet.equity.capitalA);
  const birch = companyTransactions(transactions, 'birch');
  const birchSheet = computeBalanceSheet(accounts, birch, at, undefined, 'USD');
  assert.equal(statement.lines.find(l => l.id === 'cashB')!.byCompany.birch, birchSheet.assets.cashB);
  assert.equal(statement.lines.find(l => l.id === 'dueTo')!.byCompany.birch, birchSheet.liabilities.dueTo);
  const allSheet = computeBalanceSheet(accounts, transactions, at, undefined, 'USD');
  assert.equal(statement.totals.totalAssets.gross, allSheet.totalAssets);
  assert.equal(statement.totals.totalLiabilities.gross, allSheet.totalLiabilities);
  assert.equal(statement.totals.totalEquity.gross, allSheet.totalEquity);
});
