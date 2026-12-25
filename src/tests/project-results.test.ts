/**
 * What a job earned and cost, by hand: a credit note, goods sent back and a refund take away from the job instead of
 * adding to it, on every screen that says it (Profitability by project, the Projects screen, the insights).
 *
 * March, euro books, two jobs:
 *   invoice 1   Barn 1,000.00 and Boathouse 500.00
 *   credit      Barn −200.00
 *   bill        Alder Timber: Barn 300.00, no job 90.00       supplier's credit: Barn −50.00
 *   entry       Birch Haulage 100.00, shared 70% Barn 30% Boathouse
 *   bill        Alder Timber's stock 400.00 (no cost yet), paid later (nothing new is bought)
 * Barn: 800.00 earned, 300 − 50 + 70 = 320.00 spent, 480.00 left. Boathouse: 500.00, 30.00, 470.00. No job: 90.00 spent.
 * All: 1,300.00 earned, 440.00 spent, 860.00 left. Bought: Alder 300 + 90 − 50 + 400 = 740.00, Birch 100.00.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { explainNetProfit } from '../lib/algorithms/number-explainer';
import { PARETO_ANALYSIS_ALGO } from '../lib/algorithms/pareto-analysis';
import { VENDOR_CONCENTRATION_ALGO } from '../lib/algorithms/vendor-concentration';
import { computeProjectProfitability } from '../lib/projectProfitability';
import { projectResults } from '../lib/projectResults';
import type { ChartAccount, Invoice, Project, Transaction } from '../types';

const accounts = [
  { id: 'bank', name: 'Bank', type: 'asset', category: 'Cash', code: '1010' }, { id: 'owed', name: 'Receivables', type: 'asset', category: 'Receivables', code: '1200' },
  { id: 'stock', name: 'Inventory', type: 'asset', category: 'Inventory', code: '1300' }, { id: 'owing', name: 'Payables', type: 'liability', category: 'Payables', code: '2000' },
  { id: 'sales', name: 'Sales', type: 'income', category: 'Income', code: '4000' }, { id: 'cogs', name: 'Cost of goods sold', type: 'expense', category: 'COGS', code: '5000' },
  { id: 'costs', name: 'Job costs', type: 'expense', category: 'Expense', code: '5990' },
] as unknown as ChartAccount[];
const projects = [{ id: 'p1', name: 'Barn', budgetCents: 40000 }, { id: 'p2', name: 'Boathouse', budgetCents: 0 }] as unknown as Project[];
const on = (project: string) => ({ dimensions: { project } });
const entry = (id: string, payee: string, lines: Array<[string, number, object?]>, metadata: object = {}) => ({
  id, workspaceId: 'w', date: '2026-03-10', payee, description: payee, currency: 'EUR', status: 'completed', type: 'actual', metadata,
  lines: lines.map(([accountId, amountCents, more]) => ({ accountId, amountCents, ...more })),
}) as unknown as Transaction;
const books = [
  entry('i1', 'Fernhollow', [['owed', 150000], ['sales', -100000, on('Barn')], ['sales', -50000, on('Boathouse')]], { type: 'invoice-accrual', invoiceId: 'inv1' }),
  entry('cn1', 'Fernhollow', [['owed', -20000], ['sales', 20000, on('Barn')]], { creditNoteId: 'cn1' }),
  entry('b1', 'Alder Timber', [['costs', 30000, on('Barn')], ['costs', 9000], ['owing', -39000]]),
  entry('vc1', 'Alder Timber', [['costs', -5000, on('Barn')], ['owing', 5000]]),
  entry('e1', 'Birch Haulage', [['costs', 10000, { splitAllocations: [{ ...on('Barn'), weight: 0.7 }, { ...on('Boathouse'), weight: 0.3 }] }], ['bank', -10000]]),
  entry('b2', 'Alder Timber', [['stock', 40000], ['owing', -40000]]),
  entry('pay', 'Alder Timber', [['owing', 40000], ['bank', -40000]]),
];
const invoices = [{ id: 'inv1', status: 'sent', date: '2026-03-10', currency: 'EUR', amountCents: 150000, items: [{ id: 'l1', amountCents: 100000, quantity: 1, ...on('Barn') }, { id: 'l2', amountCents: 50000, quantity: 1, ...on('Boathouse') }] }] as unknown as Invoice[];
const inputs = { transactions: books, accounts, reportingCurrency: 'EUR' };

describe('what a job earned and cost', () => {
  test('Profitability by project: credits, supplier credits and shared lines, with the budget', () => {
    const rows = computeProjectProfitability({ invoices, transactions: books, accounts, projects, baseCurrency: 'EUR' });
    assert.deepEqual(rows.map(r => [r.project, r.revenueCents, r.costCents, r.marginCents, r.budgetRemainingCents]), [
      ['Barn', 80000, 32000, 48000, 8000], ['Boathouse', 50000, 3000, 47000, null], ['Unassigned', 0, 9000, -9000, null],
    ]);
  });

  test('the Projects screen and the board say the same', () => {
    const results = projectResults(projects, books, accounts, [], 'EUR');
    assert.deepEqual(results, { p1: { incomeCents: 80000, expenseCents: 32000, actualCents: 48000, budgetCents: 40000 }, p2: { incomeCents: 50000, expenseCents: 3000, actualCents: 47000, budgetCents: 0 } });
  });

  test('goods sold and brought back leave the job without income or cost', () => {
    const sold = [
      entry('i', 'Fernhollow', [['owed', 90000], ['sales', -90000, on('Barn')]], { type: 'invoice-accrual', invoiceId: 'inv2' }),
      entry('g', 'Fernhollow', [['cogs', 60000, on('Barn')], ['stock', -60000]], { cogsForInvoiceId: 'inv2', cogsForLineId: 'l1' }),
      entry('ib', 'Fernhollow', [['owed', -90000], ['sales', 90000, on('Barn')]], { creditNoteId: 'cn2' }),
      entry('gb', 'Fernhollow', [['cogs', -60000, on('Barn')], ['stock', 60000]], { creditNoteId: 'cn2', cogsForInvoiceId: 'inv2', cogsForLineId: 'l1' }),
    ];
    const goods = [{ ...invoices[0], id: 'inv2', amountCents: 90000, items: [{ id: 'l1', itemId: 'beam', amountCents: 90000, quantity: 3, unitCostCents: 20000, ...on('Barn') }] }] as unknown as Invoice[];
    const [barn] = computeProjectProfitability({ invoices: goods, transactions: sold, accounts, projects, baseCurrency: 'EUR' });
    assert.deepEqual([barn.revenueCents, barn.costCents, barn.costIsEstimate], [0, 0, false]);
    assert.deepEqual(projectResults(projects, sold, accounts, [], 'EUR').p1.actualCents, 0);
  });

  test('a line given its job later: the cost booked before without one, and what took it back, are both of that job', () => {
    const corrected = [
      entry('g1', 'Fernhollow', [['cogs', 60000], ['stock', -60000]], { cogsForInvoiceId: 'inv2', cogsForLineId: 'l1' }),
      entry('g1r', 'Fernhollow', [['cogs', -60000], ['stock', 60000]], { isReversal: true, reversesTxId: 'g1' }),
      entry('g2', 'Fernhollow', [['cogs', 60000, on('Barn')], ['stock', -60000]], { cogsForInvoiceId: 'inv2', cogsForLineId: 'l1' }),
    ];
    const goods = [{ ...invoices[0], id: 'inv2', items: [{ id: 'l1', itemId: 'beam', amountCents: 90000, quantity: 3, ...on('Barn') }] }] as unknown as Invoice[];
    const rows = computeProjectProfitability({ invoices: goods, transactions: corrected, accounts, projects, baseCurrency: 'EUR' });
    assert.deepEqual(rows.filter(r => r.costCents).map(r => [r.project, r.costCents]), [['Barn', 60000]]);
  });

  test('an invoice not in the books yet counts without the tax inside its price', () => {
    const waiting = [{ ...invoices[0], pricesIncludeTax: true, taxInclusive: true, taxVersion: 2, taxAmountCents: 30000 }] as unknown as Invoice[];
    const rows = computeProjectProfitability({ invoices: waiting, transactions: [], accounts, projects, baseCurrency: 'EUR' });
    assert.deepEqual(rows.map(r => [r.project, r.revenueCents]), [['Barn', 80000], ['Boathouse', 40000]]);
  });

  test('the insights: the month explained, who the income comes from and who is bought from', () => {
    const month = explainNetProfit(books, '2026-03', accounts as never, 'EUR');
    assert.deepEqual([month.revenue, month.expenses, month.netProfit], [130000, 44000, 86000]);
    const vendors = VENDOR_CONCENTRATION_ALGO.compute(inputs as never, { topN: 5 });
    assert.deepEqual(vendors.charts[0].data.map(d => { const row = d as Record<string, unknown>; return [row.Vendor, row.Spend, row['Share %']]; }), [['ALDER TIMBER', 740, 88.1], ['BIRCH HAULAGE', 100, 11.9]]);
    const earned = PARETO_ANALYSIS_ALGO.compute(inputs as never, { analyzeRevenue: 1 });
    assert.deepEqual(earned.charts[0].data.map(d => { const row = d as Record<string, unknown>; return [row.Entity, row.Volume]; }), [['Fernhollow', 1300]]);
  });
});
