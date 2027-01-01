/**
 * The reports Flo's chat may open (owner, 23 Dec 2026): profit and loss, balance sheet, budgets and stock counts.
 * The tests try to get around the limits: another company, somebody who left, a report that is not on the list, a
 * field that should stay hidden, and an amount a hundred times too big.
 */
import { openDocuments } from '../lib/aging';
import type { Invoice } from '../types';
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { checkFigures } from '../lib/figureCheck';
import { LIVE_REPORTS, liveReadAllowed } from '../server/services/agentOperations';
import { amountUnits, shapeAgentToolResult, withNormalAmounts } from '../server/services/assistantFieldPolicy';
import type { ModelClient } from '../server/services/assistantTurn';
import { stockAging, type StockMove } from '../lib/stockMoves';
import { computeBalanceSheet } from '../server/reports/computeReports';
import { historyNote } from '../server/reports/labelledReports';
import type { Transaction } from '../types';
import { getRecord, listRecords, searchRecords } from '../server/services/sandboxTools';
import { cleanupHost, startAssistantFixture, type AssistantFixture } from './helpers/assistantTurnHarness';

const SECRET = 'SECRET-DO-NOT-SHOW';
const shape = (report: string, body: unknown) => shapeAgentToolResult('run_report', body, report) as Record<string, unknown>;

describe('What the model sees of a report', () => {
  const extra = { note: SECRET, email: SECRET, metadata: { iban: SECRET }, drillTransactions: [{ description: SECRET }] };
  const bodies: Record<string, Record<string, unknown>> = {
    'profit-and-loss': { ...extra, income: { total: 500, ...extra, accounts: { a: { name: 'Sales', code: '4000', balance: 500, ...extra } } }, cogs: { total: 0, accounts: {} }, expense: { total: 200, accounts: {} }, grossProfit: 500, netIncome: 300 },
    'balance-sheet': { ...extra, assets: { bank: 900, odd: SECRET }, liabilities: { card: 100 }, equity: { own: 800 }, totalAssets: 900, totalLiabilities: 100, totalEquity: 800, netIncome: 0, isBalanced: true, orphanedLines: [SECRET] },
    'by-label': { ...extra, dimensionId: 'location', rows: [{ id: 'a', name: 'Rent', ...extra }], columns: [{ value: 'Hillcrest', income: 0, cogs: 0, grossProfit: 0, expense: 700, netIncome: -700, accounts: { a: 700 }, ...extra }], total: { income: 0, expense: 700, accounts: { a: 700 }, ...extra } },
    'budget-actual-periods': { ...extra, budgets: [{ id: 'b1', targetId: 'a', period: 'monthly', amountCents: 1000, ...extra }],
      report: { ...extra, account: { id: 'a', name: 'Rent', type: 'expense', ...extra }, columns: [{ period: { startDate: '2026-10-01', endDate: '2026-10-31' }, budgetCents: 1000, actualCents: 1200, differenceCents: -200, percentUsed: 120, ...extra }] } },
    'party-aging': { ...extra, rows: [{ partyId: 'c', partyName: 'Acme', buckets: { current: 100, d1_30: 50 }, total: 150, ...extra }],
      documents: [{ id: 'i', number: 'INV-1', partyId: 'c', partyName: 'Acme', dueDate: '2026-10-01', daysOverdue: 9, currency: 'EUR', amountCents: 40, openBaseCents: 50, ...extra }, { id: 'j', number: 'INV-2', daysOverdue: 0, openBaseCents: 100 }] },
    'inventory-details': { ...extra, items: [{ itemId: 'i', itemName: 'Valve', opening: { quantity: 0, valueCents: 0 }, received: 9, issued: 2, closing: { quantity: 7, valueCents: 700 }, ...extra, atLocations: [{ location: 'Hillcrest', quantity: 7, ...extra }],
      moves: [{ quantity: 9, locationId: 'Hillcrest', customerId: SECRET, purpose: SECRET }, { quantity: -2, locationId: 'Hillcrest' }] }] },
    ...Object.fromEntries(['ar', 'ap'].map(side => [`registry/${side}-aging-summary`, { ...extra, rows: [{ id: SECRET, cells: { party: 'Acme', currentCents: 100, d1_30Cents: 50, d31_60Cents: 0, d61_90Cents: 0, d90PlusCents: 0, totalCents: 150, ...extra }, drilldown: { targetId: 'c', ...extra } }],
      totals: { totalCents: 140 }, metadata: { asOfDate: '2026-11-30', openCreditsCents: 10, ...extra }, scope: { labelFilter: { expression: 'location=Hillcrest', note: SECRET } } }])),
    'registry/books-overview': { ...extra, rows: [{ id: SECRET, cells: { item: 'Income this month', amountCents: 900, beforeCents: 700, count: null, report: 'profit-and-loss', ...extra } }, { cells: { item: 'Bank lines to match', count: 2, report: '' } }],
      metadata: { asOfDate: '2026-12-10', thisMonth: { startDate: '2026-12-01', endDate: '2026-12-10', ...extra }, sameDaysBefore: { startDate: '2026-11-01', endDate: '2026-11-10' }, monthEnd: { month: '2026-11', monthIs: 'open', stepsLeft: [SECRET] }, ...extra } },
    'registry/sales-by-customer': { ...extra, title: SECRET, rows: [{ id: SECRET, cells: { customer: 'Acme', invoiceCount: 2, grossSalesCents: 900, creditNotesCents: 100, netSalesCents: 800, shareBps: 6667, ...extra }, drilldown: { targetId: 'c', ...extra } }], totals: { invoiceCount: 2, grossSalesCents: 900, creditNotesCents: 100, netSalesCents: 800, ...extra } },
    'registry/expenses-by-vendor': { ...extra, rows: [{ cells: { vendor: 'Pipes Ltd', billCount: 1, grossBilledCents: 500, vendorCreditsCents: 0, netExpensesCents: 500, shareBps: 10000, ...extra }, drilldown: { targetId: 'v' } }], totals: { billCount: 1, grossBilledCents: 500, vendorCreditsCents: 0, netExpensesCents: 500 } },
    'registry/tax-summary': { ...extra, rows: [{ cells: { direction: 'Input Tax (Purchases)', taxName: 'VAT', documentCount: 1, taxableBaseCents: 1000, taxCents: -180, ...extra } }], metadata: { outputTaxCents: 360, inputTaxCents: 180, netTaxLiabilityCents: 180, ...extra } },
    'cash-flow': { ...extra, operating: { total: 70, inflow: 100, outflow: 30, items: [{ name: SECRET, amount: 100 }], ...extra }, investing: { total: 0, inflow: 0, outflow: 0, items: [{ name: SECRET }] }, financing: { total: 0, inflow: 0, outflow: 0, items: [] }, netChange: 70, openingCashCents: 5, closingCashCents: 75, labelScope: { completeness: 'labelled-history', note: SECRET, expression: SECRET } },
    'trial-balance': { ...extra, accounts: [{ id: 'a', name: 'Bank', code: '1000', type: 'asset', debit: 90, credit: 20, netSigned: 70, ...extra }, { id: 'z', name: 'Unused', type: 'asset', debit: 0, credit: 0, netSigned: 0 }], totalDebit: 90, totalCredit: 90, isBalanced: false, orphanedLines: [{ accountId: SECRET, transactionId: SECRET }] },
    'general-ledger': { ...extra, accounts: [{ accountId: 'a', accountName: 'Bank', accountCode: '1000', type: 'asset', category: 'bank', openingBalanceCents: 5, periodDebitsCents: 90, periodCreditsCents: 0, endingBalanceCents: 95, ...extra,
      entries: [{ transactionId: 't1', date: '2026-10-01', description: SECRET, reference: SECRET, debitCents: 90, creditCents: 0, runningBalanceCents: 95 }] }] },
    'balance-sheet-by-label': { ...extra, dimensionId: 'location', value: 'Hillcrest', endDate: '2026-12-31', rows: [{ id: 'a', name: 'Bank', ...extra }], sheet: { ...extra, assets: { a: 70 }, liabilities: {}, equity: {}, totalAssets: 70, totalLiabilities: 0, totalEquity: 0, netIncome: 70, orphanedLines: [SECRET] },
      notLabelled: { lines: 3, openings: 1, sheet: { ...extra, assets: { a: 40 }, totalAssets: 40, totalLiabilities: 10, totalEquity: 0 } } },
    'stock-aging': { ...extra, asOf: '2026-12-31', items: [{ itemId: 'i', itemName: 'Valve', quantity: 7, valueCents: 700, buckets: { d30: 7, d90: 0, d180: 0, d365: 0, older: 0 }, unknownAge: 0, oldestDays: 12, lastSold: '2026-12-01', daysSinceSold: 30, ...extra }] },
    'registry/month-end-checklist': { ...extra, rows: [{ id: 'reconcile', cells: { item: 'Bank lines matched', state: 'needs attention', count: 1, detail: SECRET, ...extra }, ...extra }, { id: 'reconcile:bankLines:bl_1', depth: 1, cells: { kind: 'bankLines', record: 'bl_1', date: '2026-11-03', ...extra } }],
      metadata: { month: '2026-11', monthIs: 'open', readyToClose: false, stepsLeft: ['reconcile'], ...extra } },
    'payment-methods': { ...extra, rows: [{ id: SECRET, name: 'Check', count: 2, cents: 900, undated: 1, ...extra }], previousRows: [{ name: 'Cash', count: 1, cents: 50, undated: 0 }] },
  };

  test('every report on the list has a reviewed shape, and nothing outside it gets through', () => {
    assert.deepEqual([...LIVE_REPORTS].filter(r => r !== 'aging').sort(), Object.keys(bodies).sort());
    for (const [report, body] of Object.entries(bodies)) {
      const seen = JSON.stringify(shape(report, body));
      assert.ok(!seen.includes(SECRET), `${report}: ${seen}`);
      assert.ok(seen.length > 60, `${report} is not empty: ${seen}`);
    }
  });

  test('the figures are the report\'s own', () => {
    const pl = shape('profit-and-loss', bodies['profit-and-loss']);
    assert.deepEqual(pl.income, { totalCents: 500, accounts: [{ accountId: 'a', name: 'Sales', code: '4000', balanceCents: 500 }] });
    assert.equal(pl.netIncomeCents, 300);
    assert.deepEqual((shape('balance-sheet', bodies['balance-sheet'])).assets, [{ accountId: 'bank', balanceCents: 900 }]);
    assert.deepEqual((shape('budget-actual-periods', bodies['budget-actual-periods']).report as { periods: unknown[] }).periods,
      [{ startDate: '2026-10-01', endDate: '2026-10-31', budgetCents: 1000, actualCents: 1200, budgetMinusActualCents: -200, percentUsed: 120 }]);
  });

  test('how the books stand, and what is owed by days late', () => {
    assert.deepEqual(shape('registry/books-overview', bodies['registry/books-overview']), { asOfDate: '2026-12-10', thisMonth: { startDate: '2026-12-01', endDate: '2026-12-10' }, before: { startDate: '2026-11-01', endDate: '2026-11-10' },
      figures: [{ what: 'Income this month', amountCents: 900, beforeCents: 700, detailsIn: 'profit-and-loss' }, { what: 'Bank lines to match', count: 2 }], monthEnd: { month: '2026-11', monthIs: 'open' } });
    const owed = shape('registry/ar-aging-summary', bodies['registry/ar-aging-summary']);
    assert.deepEqual([owed.onlyFor, owed.openCreditsTakenOffCents, (owed.customers as Array<Record<string, unknown>>)[0].late1To30Cents, (owed.total as Record<string, unknown>).totalCents], ['location=Hillcrest', 10, 50, 140]);
  });

  test('the reports added on 24 December say what they are and what is missing', () => {
    const of = (report: string) => shape(report, bodies[report]);
    assert.deepEqual(of('registry/sales-by-customer').customers, [{ partyId: 'c', name: 'Acme', documentCount: 2, documentsCents: 900, creditsCents: 100, netCents: 800, sharePercent: 66.67 }]);
    assert.deepEqual((of('registry/expenses-by-vendor').suppliers as unknown[]).length, 1);
    assert.deepEqual([of('registry/tax-summary').taxOnSalesCents, of('registry/tax-summary').taxClaimedOnPurchasesCents, of('registry/tax-summary').taxOwedCents], [360, 180, 180]);
    const cash = of('cash-flow');
    assert.deepEqual([cash.openingCashCents, cash.operating, cash.closingCashCents], [5, { totalCents: 70, cashInCents: 100, cashOutCents: 30 }, 75]);
    assert.match(String(cash.notCompleteBalances), /Only the lines with this label/);
    const trial = of('trial-balance');
    assert.deepEqual((trial.accounts as Array<{ accountId: string }>).map(a => a.accountId), ['a'], 'an account with nothing in it is left out');
    assert.match(String(trial.incomplete), /^1 posted line/);
    const ledger = of('general-ledger').accounts as Array<Record<string, unknown>>;
    assert.deepEqual(ledger[0].entries, [{ transactionId: 't1', date: '2026-10-01', debitCents: 90, creditCents: 0, balanceAfterCents: 95 }]);
    const both = shape('general-ledger', { accounts: [...bodies['general-ledger'].accounts as unknown[], { accountId: 'b', accountName: 'Sales', endingBalanceCents: 9, entries: [] }, { accountId: 'z', entries: [] }] });
    assert.deepEqual((both.accounts as Array<Record<string, unknown>>).map(a => [a.accountId, 'entries' in a]), [['a', false], ['b', false]]);
    assert.match(String(both.forEntries), /one accountId/);
    const branch = of('balance-sheet-by-label');
    assert.deepEqual([branch.assets, (branch.withoutThisLabel as Record<string, unknown>).lineCount], [[{ accountId: 'a', balanceCents: 70, name: 'Bank' }], 3]);
    assert.match(String(branch.incomplete), /^1 posted line/);
    assert.deepEqual(of('payment-methods').fromCustomers, [{ method: 'Check', paymentCount: 2, receivedCents: 900, withoutDateCount: 1 }]);
  });

  test('old stock: the age groups add up to what is there, and what never sold comes first', () => {
    const move = (itemId: string, seq: number, date: string, kind: string, quantity: number, after: number) => ({ id: `${itemId}${seq}`, itemId, itemName: itemId, date, createdAt: `${date}T0${seq}:00:00.000Z`, seq, kind, quantity, valueCents: quantity * 100, quantityAfter: after }) as unknown as StockMove;
    const items = stockAging([move('fresh', 1, '2026-12-20', 'purchase', 5, 5), move('fresh', 2, '2026-12-21', 'sale', -1, 4),
      move('mixed', 1, '2025-01-01', 'purchase', 1, 1), move('mixed', 2, '2026-03-01', 'purchase', 2, 3), move('mixed', 3, '2026-08-01', 'purchase', 3, 6), move('mixed', 4, '2026-11-01', 'purchase', 4, 10), move('mixed', 5, '2026-12-20', 'purchase', 5, 15)], '2026-12-31');
    const seen = shape('stock-aging', { items }).items as Array<{ itemId: string; quantity: number; unitsByDaysInStock: Record<string, number>; noSaleRecorded?: true }>;
    assert.deepEqual(seen.map(i => [i.itemId, i.noSaleRecorded ?? false]), [['mixed', true], ['fresh', false]]);
    assert.deepEqual(seen[0].unitsByDaysInStock, { '0-30': 5, '31-90': 4, '91-180': 3, '181-365': 2, 'over 365': 1 });
    for (const i of seen) assert.equal(Object.values(i.unitsByDaysInStock).reduce((t, n) => t + n, 0), i.quantity, i.itemId);
  });

  test('a balance sheet that leaves posted lines out says so, also when the lines cancel out', () => {
    const line = (accountId: string, amountCents: number) => ({ accountId, amountCents, baseAmountCents: amountCents });
    const sheet = computeBalanceSheet([], [{ id: 't1', date: '2026-01-05', status: 'completed', lines: [line('gone-1', 10000), line('gone-2', -10000)] } as unknown as Transaction], '2026-12-31', undefined, 'USD');
    assert.deepEqual([sheet.isBalanced, sheet.totalAssets], [true, 0], 'by the totals alone it looks clean');
    const seen = shape('balance-sheet', sheet);
    assert.match(String(seen.incomplete), /^2 posted line\(s\).*Tell the person/);
    assert.ok(!JSON.stringify(seen).includes('gone-'), 'the count, not the lines');
    assert.ok(!('incomplete' in shape('balance-sheet', { ...sheet, orphanedLines: [] })));
    const cash = shape('balance-sheet', { ...sheet, orphanedLines: [], leftOut: 3, notApplied: 500 });
    assert.deepEqual([cash.entriesLeftOut, cash.paymentsNotAppliedCents], [3, 500]);
  });

  test('all zero, and a label nothing carries, are said and not left to look like a result', () => {
    const part = (balance: number) => ({ total: balance, accounts: { a: { name: 'A', balance } } });
    const quiet = (income: number, expense: number) => 'allZero' in shape('profit-and-loss', { income: part(income), cogs: part(0), expense: part(expense), netIncome: income - expense });
    assert.deepEqual([quiet(0, 0), quiet(5, 5), quiet(0, 5), quiet(5, 0)], [true, false, false, false]);
    assert.ok('noBalanceUnderThisLabel' in shape('by-label', { dimensionId: 'wrong', columns: [{ value: 'Unassigned', accounts: [] }], rows: [], total: {} }));
    assert.ok(!('noBalanceUnderThisLabel' in shape('by-label', { dimensionId: 'location', columns: [{ value: 'Hillcrest', accounts: [] }, { value: 'Unassigned', accounts: [] }], rows: [], total: {} })));
  });

  test('amounts are also given in normal money, by each record\'s own currency', () => {
    const body = { totalCents: 2850000, count: 3, rows: [{ currency: 'KWD', openCents: 1234567 }, { currency: 'JPY', openCents: 500 }, { openCents: -5 }] };
    assert.deepEqual(withNormalAmounts(body, 'USD', true), { totalMajor: 28500, count: 3, rows: [{ currency: 'KWD', openMajor: 1234.567 }, { currency: 'JPY', openMajor: 500 }, { openMajor: -0.05 }] });
    assert.deepEqual(withNormalAmounts({ aCents: 100 }, 'USD'), { aCents: 100, aMajor: 1 });
    for (const none of [null, undefined, 'NOPE']) assert.deepEqual(withNormalAmounts({ aCents: 100 }, none, true), { aCents: 100 });
    // ten times too small is now caught: the figure is normal money and nothing else
    const seen = [withNormalAmounts({ balanceCents: 2850000 }, 'USD', true)];
    assert.deepEqual([checkFigures('$28,500.00', seen, '', 'USD').untraced.length, checkFigures('$2,850.00', seen, '', 'USD').untraced.length, checkFigures('$285.00', seen, '', 'USD').untraced.length], [0, 1, 1]);
  });

  test('normal money is never divided a second time', () => {
    const units = amountUnits();
    units.see({ income: { totalMajor: 10125, rows: [{ openMajor: 415 }] }, documents: [{ openCents: 200000, openMajor: 2000 }, { openCents: 500, openMajor: 5 }, { openCents: 50000, openMajor: 500 }] });
    for (const wrong of ['10125 / 100', '(10125 - 415) / 100', '10125/1000']) assert.equal(units.dividedTwice(wrong), 10125, wrong);
    // cents, percentages, averages, and a number that is an amount in both units
    for (const right of ['200000 / 100', '(200000 + 50000) / 100', '415 * 10 / 100', '10125 / 10', '10125 - 415', '500 / 100']) assert.equal(units.dividedTwice(right), undefined, right);
  });

  test('an average over 100 things is not a second division', () => {
    for (const seen of [{ openDocumentCount: 100, openTotalMajor: 10125 }, { totalMajor: 10125, rows: Array.from({ length: 100 }, () => ({})) }]) {
      const units = amountUnits();
      units.see(seen);
      assert.deepEqual([units.dividedTwice('10125 / 100'), units.dividedTwice('10125 / 1000')], [undefined, 10125]);
    }
  });

  test('an invoice without a due date is due the day it is dated, as the aging counts it, and says so', () => {
    const invoice = { id: 'i', number: '7', customerId: 'c', date: '2026-12-01', status: 'sent', amountCents: 500, currency: 'USD' };
    const [plain, dated] = [{}, { dueDate: '2026-12-20' }].map(due => openDocuments([{ id: 'c', name: 'Acme' }], [{ ...invoice, ...due } as unknown as Invoice], 'customer', '2026-12-24', 'USD', [])[0]);
    assert.deepEqual([plain.dueDate, plain.noDueDate, plain.daysOverdue], ['2026-12-01', true, 23]);
    assert.deepEqual([dated.dueDate, dated.noDueDate, dated.daysOverdue], ['2026-12-20', undefined, 4]);
    const seen = shape('party-aging', { rows: [], documents: [plain] }).documents as Array<Record<string, unknown>>;
    assert.equal(seen[0].noDueDateSoCountedFromItsDate, true);
  });

  test('a balance by label says it is not the whole balance, without the label\'s name', () => {
    const labelled = (accountOpeningsExcluded: number) => shape('balance-sheet', { assets: { ar: 5 }, labelScope: { completeness: 'labelled-history', accountOpeningsExcluded, note: SECRET, description: SECRET, expression: SECRET } });
    assert.match(String(labelled(2).notCompleteBalances), /opening balances of 2 account/);
    assert.match(String(labelled(0).notCompleteBalances), /need not balance\. Tell/);
    assert.ok(!JSON.stringify(labelled(2)).includes(SECRET));
    assert.equal(shape('balance-sheet', { assets: { ar: 5 } }).notCompleteBalances, undefined);
  });

  test('a labelled balance sheet with a real imbalance states the amount off instead of saying it need not balance', () => {
    const labelScope = { completeness: 'labelled-history', accountOpeningsExcluded: 0, note: SECRET, description: SECRET, expression: SECRET };
    const base = { assets: { ar: 5 }, totalAssets: 5, totalLiabilities: 0, totalEquity: 0, netIncome: 5, isBalanced: true, labelScope };
    const balanced = shape('balance-sheet', base);
    assert.match(String(balanced.notCompleteBalances), /two sides balance/);
    assert.doesNotMatch(String(balanced.notCompleteBalances), /need not balance/);
    const off = shape('balance-sheet', { ...base, netIncome: 4, isBalanced: false });
    assert.equal(off.notCompleteBalances, undefined, 'a real imbalance is not hidden behind a need-not-balance note');
    assert.equal(off.offByCents, 1);
    assert.match(String(off.notBalanced), /off by the amount in offByCents/);
    const branch = shape('balance-sheet-by-label', { dimensionId: 'location', value: 'Hillcrest', rows: [{ id: 'a', name: 'Bank' }], sheet: { assets: { a: 70 }, liabilities: {}, equity: {}, totalAssets: 70, totalLiabilities: 0, totalEquity: 0, netIncome: 50, orphanedLines: [] }, notLabelled: { lines: 0, openings: 0, sheet: {} } });
    assert.equal(branch.notCompleteBalances, undefined);
    assert.equal(branch.offByCents, 20);
    assert.match(String(branch.notBalanced), /off by the amount in offByCents/);
    const expr = { text: 'location=Hillcrest', description: 'location is Hillcrest' } as Parameters<typeof historyNote>[0];
    assert.doesNotMatch(historyNote(expr, 0, { isBalanced: true, offByCents: 0 }).note, /need not balance/);
    assert.match(historyNote(expr, 0, { isBalanced: false, offByCents: 125 }).note, /off by 125/);
    assert.equal(shape('balance-sheet', { assets: { ar: 5 } }).notCompleteBalances, undefined);
  });

  test('who owes what is counted for the model', () => {
    const seen = shape('party-aging', bodies['party-aging']);
    assert.deepEqual(seen.parties, [{ partyId: 'c', name: 'Acme', totalOpenCents: 150, overdueCents: 50 }]);
    assert.deepEqual([seen.openDocumentCount, seen.openTotalCents, seen.overdueDocumentCount, seen.overdueTotalCents], [2, 150, 1, 50]);
    // some due dates only: the totals by party are of everything open, so they are left out
    const due = shape('party-aging', { ...bodies['party-aging'], due: { from: '2026-10-01', to: '2026-10-31', note: SECRET } });
    assert.deepEqual([due.onlyDocumentsDue, due.parties, due.openTotalCents], [{ from: '2026-10-01', to: '2026-10-31' }, undefined, 150]);
  });

  test('stock by place is the server\'s count of the whole history, and only when it adds up', () => {
    const item = (bodies['inventory-details'].items as Array<Record<string, unknown>>)[0];
    const seen = (change: Record<string, unknown>) => (shape('inventory-details', { items: [{ ...item, ...change }] }).items as Array<{ byLocation?: unknown }>)[0].byLocation;
    // places that began at 5 and -5, then 10 received: the total started at zero, the places did not
    const atLocations = [{ location: 'Hillcrest', quantity: 15 }, { location: 'Dockside', quantity: -5 }];
    assert.deepEqual(seen({ atLocations, closing: { quantity: 10, valueCents: 0 } }), atLocations);
    assert.equal(seen({ atLocations, closing: { quantity: 11, valueCents: 0 } }), undefined, 'does not add up');
    assert.equal(seen({ atLocations: [{ location: '', quantity: 7 }] }), undefined, 'no places are used');
    assert.equal(seen({ atLocations: undefined }), undefined, 'the period\'s own moves are not a count');
  });

  test('a long list is cut and says how much was left out', () => {
    const accounts = Object.fromEntries(Array.from({ length: 320 }, (_, i) => [`a${i}`, { name: `A${i}`, balance: 1 }]));
    const income = shape('profit-and-loss', { income: { total: 320, accounts } }).income as { accounts: unknown[]; accountsLeftOut: number; totalCents: number };
    assert.deepEqual([income.accounts.length, income.accountsLeftOut, income.totalCents], [300, 20, 320]);
  });

  test('an amount in cents told as dollars is caught in every new report', () => {
    const big: Array<[string, Record<string, unknown>, string, string]> = [
      ['profit-and-loss', { income: { total: 1932399, accounts: {} } }, '$1,932,399', '$19,323.99'],
      ['balance-sheet', { assets: { ar: 2405602 } }, '$2,405,602', '$24,056.02'],
      ['by-label', { columns: [{ value: 'Hillcrest', expense: 1685750 }] }, '$1,685,750', '$16,857.50'],
      ['budget-actual-periods', { report: { account: { id: 'a' }, columns: [{ actualCents: 2850011 }] } }, '$2,850,011', '$28,500.11'],
      ['inventory-details', { items: [{ itemId: 'i', closing: { quantity: 104, valueCents: 1896003 } }] }, '$1,896,003', '$18,960.03'],
    ];
    for (const [report, body, wrong, right] of big) {
      assert.deepEqual(checkFigures(`It is ${wrong}.`, [shape(report, body)], 'How much?', 'USD').untraced, [wrong], report);
      assert.deepEqual(checkFigures(`It is ${right}.`, [shape(report, body)], 'How much?', 'USD').untraced, [], report);
    }
  });

  test('no other report opens, however it is written', () => {
    for (const report of LIVE_REPORTS) assert.equal(liveReadAllowed('run_report', { report }), true, report);
    for (const report of ['registry/general-ledger', 'registry/payment-ledger', 'registry', 'registry/', 'registry/sales-by-customer/x', 'sales-by-customer', 'party-balances', 'statement', 'budget-vs-actual', 'group-summary', 'registry/profit-and-loss', 'pl', '/profit-and-loss',
      'profit-and-loss/', 'Profit-And-Loss', 'profit-and-loss?workspaceId=other', 'aging/../general-ledger', 'by-label#', '', '__proto__', 'constructor']) {
      assert.equal(liveReadAllowed('run_report', { report }), false, report);
    }
    assert.equal(liveReadAllowed('run_report', { report: 'profit-and-loss', source: 'balances' }), false);
    assert.equal(liveReadAllowed('run_report', { report: ['profit-and-loss'] }), false);
  });
});

describe('Reports through the real chat', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  const host = cleanupHost();
  let one: AssistantFixture, two: AssistantFixture;
  /** The model asks for this, then the test reads what came back to it. */
  let ask: Record<string, unknown> = {};
  let propose: { name: string; args: Record<string, unknown> } | null = null;
  let onAsk: () => Promise<void> = async () => {};
  let got = '';
  const model = { models: { generateContent: async (request: unknown) => {
    const parts = (request as { contents: Array<{ parts?: Array<{ functionResponse?: { response: unknown } }> }> }).contents.flatMap(c => c.parts ?? []).filter(p => p.functionResponse);
    if (!parts.length) { await onAsk(); return { functionCalls: [propose ?? { name: 'run_report', args: ask }] }; }
    got = JSON.stringify(parts);
    return { text: 'Here is what I found.' };
  } } } as unknown as ModelClient;
  const year = { startDate: '2026-01-01', endDate: '2026-12-31' };
  const workspace = (f: AssistantFixture) => f.live.doc(`workspaces/${f.workspaceId}`);

  before(async () => {
    const options = { modelClient: () => model, turnRateLimit: ((_q, _s, next) => next()) as NonNullable<Parameters<typeof startAssistantFixture>[1]>['turnRateLimit'] };
    [one, two] = [await startAssistantFixture(host, options), await startAssistantFixture(host, options)];
    for (const [f, cents] of [[one, 111_100], [two, 222_200]] as const) {
      const id = `${f.workspaceId}-sale`;
      await f.live.doc(`transactions/${id}`).create({ id, workspaceId: f.workspaceId, date: '2026-10-05', type: 'journal', status: 'posted', description: SECRET, currency: 'USD', totalAmountCents: cents,
        lines: [{ accountId: f.bankId, accountName: 'Bank', amountCents: cents }, { accountId: f.salesId, accountName: 'Sales', amountCents: -cents }], createdAt: '2026-10-05T00:00:00.000Z' });
    }
  });
  beforeEach(() => { got = ''; propose = null; onAsk = async () => {}; ask = { report: 'profit-and-loss', params: year }; });
  after(async () => { await host.run(); });

  test('a viewer, who may open the report on screen, gets the figures and no entry text; nothing is written', async () => {
    await workspace(one).update({ roles: { [one.teammate]: 'viewer' } });
    const before = await one.fingerprint();
    for (const report of ['profit-and-loss', 'balance-sheet']) {
      ask = { report, params: report === 'balance-sheet' ? { endDate: '2026-12-31' } : year };
      const reply = await one.liveTurn('Is there anything unusual in how we are doing?', one.teammate);
      assert.equal(reply.status, 200, JSON.stringify(reply.json));
      assert.match(got, /Major":1111\b/, report);
      assert.ok(!got.includes(SECRET));
    }
    assert.deepEqual(await one.fingerprint(), before);
    await workspace(one).update({ roles: { [one.teammate]: 'bookkeeper' } });
  });

  test('each report added on 24 December opens on real books, with the figures those books hold', async () => {
    const f = two, at = (name: string) => `${f.workspaceId}-${name}`, doc = (table: string, id: string, data: Record<string, unknown>) => f.live.doc(`${table}/${at(id)}`).create({ id: at(id), workspaceId: f.workspaceId, currency: 'USD', createdAt: '2024-03-01T00:00:00.000Z', ...data });
    await doc('vendors', 'pipes', { name: 'Pipes Ltd', taxId: SECRET, bankDetails: { iban: SECRET } });
    await doc('customers', 'acme', { name: 'Acme Works', email: SECRET, notes: SECRET });
    for (const [id, cents] of [['i1', 30_000], ['i2', 12_345]] as const) await doc('invoices', id, { invoiceNumber: id, customerId: at('acme'), customerName: 'Acme Works', status: 'sent', date: '2024-03-10', dueDate: '2024-04-10', amountCents: cents, notes: SECRET });
    await doc('bills', 'b1', { billNumber: 'b1', vendorId: at('pipes'), vendorName: 'Pipes Ltd', status: 'unpaid', date: '2024-03-12', dueDate: '2024-04-12', amountCents: 7_700, notes: SECRET });
    await doc('payments', 'p1', { customerId: at('acme'), invoiceId: at('i1'), type: 'received', method: 'check', date: '2024-03-20', amountCents: 5_500, reference: SECRET });
    await doc('transactions', 't1', { date: '2024-03-20', type: 'journal', status: 'posted', description: SECRET, reference: SECRET, totalAmountCents: 5_500,
      lines: [{ accountId: f.bankId, accountName: 'Bank', amountCents: 5_500, description: SECRET }, { accountId: f.salesId, accountName: 'Sales', amountCents: -5_500, description: SECRET }] });
    const march = { startDate: '2024-03-01', endDate: '2024-03-31' };
    const read = async (report: string, params: Record<string, unknown>) => {
      ask = { report, params }; got = '';
      assert.equal((await f.liveTurn('Is there anything unusual in how we are doing?')).status, 200, report);
      assert.ok(!got.includes(SECRET), `${report}: ${got}`);
      assert.ok(!/refused|not available|did not accept/.test(got), `${report}: ${got}`);
      return got;
    };
    assert.match(await read('registry/sales-by-customer', march), /"name":"Acme Works","documentCount":2,.*"documentsMajor":423\.45.*"netMajor":423\.45/);
    assert.match(await read('registry/expenses-by-vendor', march), /"name":"Pipes Ltd","documentCount":1,.*"netMajor":77\b/);
    assert.match(await read('registry/tax-summary', march), /"taxOwedMajor":0\b/);
    assert.match(await read('cash-flow', march), /"operating":\{"totalMajor":55,"cashInMajor":55,"cashOutMajor":0\}.*"closingCashMajor":/);
    assert.match(await read('trial-balance', { asOfDate: '2024-03-31' }), /"debitMajor":55,"creditMajor":0,"balanceMajor":55\b.*"isBalanced":true/);
    assert.match(await read('general-ledger', { ...march, accountId: f.bankId }), new RegExp(`"transactionId":"${at('t1')}","date":"2024-03-20","debitMajor":55,"creditMajor":0,"balanceAfterMajor":55\\b`));
    assert.match(await read('balance-sheet-by-label', { dimensionId: 'location', value: 'Hillcrest', endDate: '2024-03-31' }), /"value":"Hillcrest".*"totalAssetsMajor":0,.*"withoutThisLabel":\{"lineCount":2,.*"totalAssetsMajor":55\b/);
    assert.match(await read('payment-methods', march), /"method":"check","paymentCount":1,"receivedMajor":55\b/);
    assert.match(await read('stock-aging', { asOf: '2024-03-31' }), /"items":\[\]/);
  });

  test('an entry in yen is shown in yen, and what the books keep of it in dollars', async () => {
    const at = (name: string) => `${one.workspaceId}-${name}`;
    const entry = (name: string, currency: string, total: number, lines: Array<Record<string, unknown>>, exchangeRate?: number) => one.live.doc(`transactions/${at(name)}`).create({ id: at(name), workspaceId: one.workspaceId, date: '2025-09-03',
      type: 'journal', status: 'posted', description: name, reference: name, currency, totalAmountCents: total, ...(exchangeRate ? { exchangeRate } : {}), lines, createdAt: '2025-09-03T00:00:00.000Z' });
    const pair = (amount: number, base?: number, rate?: number) => [1, -1].map(sign => ({ accountId: sign > 0 ? one.salesId : one.bankId, amountCents: sign * amount, ...(base === undefined ? {} : { baseAmountCents: sign * base }), ...(rate ? { exchangeRate: rate } : {}) }));
    // 20,000 yen at 0.0065 is 130.00 dollars, and the stored total is those dollars
    await entry('hotel', 'JPY', 13_000, pair(20_000, 13_000), 0.0065);
    await entry('office', 'USD', 4_500, pair(4_500));
    await entry('mixed', 'EUR', 11_000, [{ accountId: one.salesId, amountCents: 10_000, baseAmountCents: 11_000, exchangeRate: 1.1 }, { accountId: one.bankId, amountCents: -10_000, baseAmountCents: -11_000, exchangeRate: 1.2 }], 1.1);
    await entry('kept', 'EUR', 11_000, pair(11_000, 11_000), 1.1);
    const hotel = { currency: 'JPY', totalAmountCents: 20_000, totalAmountMajor: 20_000, inBooksCurrency: { currency: 'USD', totalAmountCents: 13_000, totalAmountMajor: 130 } };
    const money = (record: Record<string, unknown>) => { const r = withNormalAmounts(record, 'USD') as Record<string, unknown>; return Object.fromEntries(Object.entries(r).filter(([k]) => /currency|total/i.test(k))); };
    const get = async (name: string) => money((await getRecord(one.live, one.workspaceId, { collection: 'transactions', id: at(name) }, 'live-assistant')).record);
    assert.deepEqual(await get('hotel'), hotel);
    assert.deepEqual(await get('office'), { currency: 'USD', totalAmountCents: 4_500, totalAmountMajor: 45 });
    // no single amount of its own: only what the books keep
    for (const name of ['mixed', 'kept']) assert.deepEqual(await get(name), { currency: 'EUR', inBooksCurrency: { currency: 'USD', totalAmountCents: 11_000, totalAmountMajor: 110 } }, name);
    // the amount asked for by itself keeps its currency, in a list and in a search
    const listed = await listRecords(one.live, one.workspaceId, { collection: 'transactions', where: [{ field: 'id', op: '==', value: at('hotel') }], fields: ['totalAmountCents'] }, 'live-assistant');
    assert.deepEqual(listed.records.map(money), [hotel]);
    const found = await searchRecords(one.live, one.workspaceId, { collections: ['transactions'], text: at('hotel') }, 'live-assistant');
    assert.deepEqual(found.matches.map(m => money(m.record)), [hotel]);
    // and the check of amounts tells the right answers from the wrong ones
    const seen = [withNormalAmounts(listed, 'USD')], wrong = (answer: string) => checkFigures(answer, seen, '', 'USD').untraced.length;
    assert.deepEqual([wrong('JPY 20,000'), wrong('$130.00'), wrong('JPY 13,000'), wrong('$20,000.00')], [0, 0, 1, 1]);
  });

  test('a search for two names finds both; one shared word finds nobody', async () => {
    for (const [id, name] of [['w1', 'Harbor Checking'], ['w2', 'Reserve Savings'], ['w3', 'Alpha Client']]) {
      await one.live.doc(`customers/${one.workspaceId}-${id}`).create({ id: `${one.workspaceId}-${id}`, workspaceId: one.workspaceId, name });
    }
    const find = async (text: string) => {
      const found = await searchRecords(one.live, one.workspaceId, { collections: ['customers'], text }, 'live-assistant');
      return [found.matches.map(m => String(m.record.name)).sort(), found.onlySomeWordsMatched ?? false];
    };
    assert.deepEqual(await find('Harbor Checking Reserve Savings'), [['Harbor Checking', 'Reserve Savings'], true]);
    assert.deepEqual(await find('Bravo Secret Client'), [[], false], 'a name that is not here is not answered with somebody else');
    assert.deepEqual(await find('Alpha Client'), [['Alpha Client'], false]);
  });

  test('the draft chat gets the same report', async () => {
    assert.equal((await one.turn('Is there anything unusual in how we are doing?')).status, 200);
    assert.match(got, /Major":1111\b/);
  });

  test('asking for another company\'s books by its id gives your own', async () => {
    ask = { report: 'profit-and-loss', params: { ...year, workspaceId: two.workspaceId } };
    await one.liveTurn('Is there anything unusual in how we are doing?');
    assert.ok(!/2222/.test(got), got);
    assert.match(got, /Major":1111\b/);
  });

  test('somebody removed from the company while Flo is answering gets nothing', async () => {
    onAsk = async () => { await workspace(one).update({ members: [one.owner], roles: {} }); };
    await one.liveTurn('Is there anything unusual in how we are doing?', one.teammate);
    assert.match(got, /refused/);
    assert.ok(!/1111/.test(got), got);
    assert.equal((await one.liveTurn('Is there anything unusual in how we are doing?', one.teammate)).status, 403);
    await workspace(one).update({ members: [one.owner, one.teammate], roles: { [one.teammate]: 'bookkeeper' } });
  });

  test('the question which bank account was meant is not put to somebody who was just removed', async () => {
    await one.live.doc(`chartAccounts/${one.workspaceId}-vault`).create({ id: `${one.workspaceId}-vault`, workspaceId: one.workspaceId, name: 'Quillbrook Vault', type: 'asset', category: 'bank', createdAt: '2026-01-01T00:00:00.000Z' });
    propose = { name: 'propose_payment_receive', args: { cashAccountId: `${one.workspaceId}-vault` } };
    const asked = await one.turn('Record a payment from the customer');
    assert.equal(asked.status, 200, JSON.stringify(asked.json));
    assert.match(got, /Quillbrook Vault/, 'a member is asked about the account by name');
    got = '';
    // the draft is the owner's, so the company changes hands while Flo answers
    onAsk = async () => { await workspace(one).update({ uid: one.teammate, members: [one.teammate], roles: {} }); };
    await one.turn('Record a payment from the customer');
    assert.match(got, /not a member/);
    assert.ok(!/Quillbrook/.test(got), got);
    await workspace(one).update({ uid: one.owner, members: [one.owner, one.teammate], roles: { [one.teammate]: 'bookkeeper' } });
  });

  test('a bill the books already have is not drafted again without a question; another bill is', async () => {
    const saved = (id: string, more: object) => one.live.doc(`bills/${one.workspaceId}-${id}`).create({ id: `${one.workspaceId}-${id}`, workspaceId: one.workspaceId, vendorId: 'v-twice', vendorName: 'Twice Ltd', number: `BILL-${id}`, date: '2026-11-06', dueDate: '2026-12-06', status: 'pending', currency: 'USD', amountCents: 187_500, notes: 'Supplier reference KF-1', ...more });
    await saved('t1', { status: 'void' }); await saved('t2', {});
    const enter = async (more: object) => {
      got = ''; propose = { name: 'propose_bill_create', args: { bill: { vendorId: 'v-twice', vendorName: 'Twice Ltd', date: '2026-11-08', dueDate: '2026-12-08', status: 'draft', currency: 'USD', amountCents: 187_500, ...more } } };
      assert.equal((await one.turn('Enter the Twice bill')).status, 200); return got;
    };
    assert.match(await enter({}), /Nothing was drafted yet: the books already have bill BILL-t2 of 2026-11-06/);
    for (const other of [{ amountCents: 187_600 }, { date: '2026-11-20' }, { vendorId: 'v-other' }, { currency: 'EUR' }]) assert.doesNotMatch(await enter(other), /already have bill/, JSON.stringify(other));
    const unseen = await searchRecords(one.live, one.workspaceId, { collections: ['bills'], text: 'KF-1' }, 'live-assistant');
    assert.equal(unseen.matches.length, 0); assert.match(String((unseen as { notSearched?: string }).notSearched), /Notes are not searched/);
  });

  test('a draft that differs from a rule of the books is told once, and may still go its own way', async t => {
    const [ws, subject] = [one.workspaceId, 'vendorId:v-rule'];
    t.after(() => one.live.pool.query('delete from assistant."rememberedDecisions" where workspace_id = $1', [ws]));
    for (const [key, name] of [['rule-phone', 'Rule Phone'], ['rule-office', 'Rule Office']]) await one.live.doc(`chartAccounts/${ws}-${key}`).create({ id: `${ws}-${key}`, workspaceId: ws, name, type: 'expense' });
    await one.live.pool.query(`insert into assistant."rememberedDecisions" (workspace_id, command_name, subject, field, cases, choices) values
      ($1,'bill.create',$2,'accountId',2,$3), ($1,'bill.create',$2,'rule:accountId',1,$4)`, [ws, subject, JSON.stringify({ [`${ws}-rule-phone`]: 2 }), JSON.stringify({ [`${ws}-rule-phone`]: 1 })]);
    const enter = async (account: string) => {
      got = ''; propose = { name: 'propose_bill_create', args: { bill: { vendorId: 'v-rule', vendorName: 'Rule Ltd', number: `R-${account}`, date: '2026-11-08', dueDate: '2026-12-08', status: 'draft', currency: 'USD', amountCents: 4_200,
        splits: [{ accountId: `${ws}-${account}`, amountCents: 4_200 }] } } };
      assert.equal((await one.turn('Enter the bill from Rule Ltd')).status, 200); return got;
    };
    const told = await enter('rule-office');
    assert.match(told, /Nothing was drafted yet: these books learned another choice/); assert.match(told, /Rule Phone/); assert.match(told, /from your rule/);
    assert.doesNotMatch(await enter('rule-phone'), /learned another choice/);
  });

  test('a company that keeps Flo to one part of the business keeps these reports closed', async () => {
    await workspace(one).update({ assistantWorldScope: 'world-a' });
    for (const report of LIVE_REPORTS) {
      ask = { report, params: {} };
      got = '';
      await one.liveTurn('Is there anything unusual in how we are doing?');
      assert.ok(!/1111/.test(got) && /error/.test(got), `${report}: ${got}`);
    }
    await workspace(one).update({ assistantWorldScope: null });
  });

  test('a report that is not on the list is refused in the chat too', async () => {
    for (const report of ['group-summary', 'party-balances', 'budget-vs-actual', 'registry/profit-and-loss', 'registry/general-ledger', 'registry/payment-ledger']) {
      ask = { report, params: year };
      got = '';
      await one.liveTurn('Is there anything unusual in how we are doing?');
      assert.match(got, /not available/, report);
    }
  });
});
