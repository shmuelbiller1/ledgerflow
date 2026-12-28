/** Faults from the outside reports of #1671 that were real; each case failed before its fix. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { budgetPeriodMonths } from '../lib/bookAlerts';
import { computeBudgetActual, type SavedBudget } from '../lib/budgetActual';
import { IntercompanyEliminationEngine } from '../lib/intercompanyElimination';
import { keepCompany, mapReceiptToCoordinates } from '../lib/receiptIngestion';
import { findTaxDifferences, taxAdjustmentEntry } from '../areas/tax/domain/taxRecompute';
import { partitionGroups } from '../server/commands/reviewManifest';
import { documentLinkEditRefusal, documentPostedByServer } from '../server/services/serverPostedDocuments';
import { buildWorldEliminationPlan } from '../server/services/worldEliminationService';
import type { Invoice, Transaction, TransactionLine } from '../types';
import { makeChartAccount, makeTransaction } from './fixtures';

const sales = makeChartAccount({ id: 'sales', name: 'Sales', type: 'income' });
const cost = makeChartAccount({ id: 'cost', name: 'Cost of sales', type: 'expense' });
const line = (accountId: string, amountCents: number, world?: string, more: Partial<TransactionLine> = {}): TransactionLine =>
  ({ accountId, amountCents, ...(world ? { dimensions: { world } } : {}), ...more });

const between = (over: Partial<Transaction> = {}) => makeTransaction({
  id: 'trade', date: '2026-04-01', currency: 'EUR', exchangeRate: 1.15, lines: [line('sales', -10_000, 'North'), line('cost', 10_000, 'South')], ...over,
});
const eliminate = (transactions: Transaction[]) => buildWorldEliminationPlan({
  workspaceId: 'w', uid: 'u', workspace: { currency: 'USD', dimensions: [{ id: 'world', isWorld: true }] }, accounts: [sales, cost], asOfDate: '2026-05-01', transactions,
});

test('BUG-10: trade between companies in another currency is taken out at what it put into the books', () => {
  const [planned] = eliminate([between()]).entries;
  const entry = planned.entry as unknown as Transaction;
  assert.deepEqual(entry.lines.map(l => l.amountCents), [11_500, -11_500]);
  assert.deepEqual([planned.amountCents, entry.totalAmountCents, entry.currency, entry.exchangeRate], [11_500, 11_500, 'USD', undefined]);
  // amounts the entry settled itself are the ones the books hold
  const settled = eliminate([between({ lines: [line('sales', -10_000, 'North', { baseAmountCents: -11_501 }), line('cost', 10_000, 'South', { baseAmountCents: 11_501 })] })]).entries[0].entry as unknown as Transaction;
  assert.deepEqual(settled.lines.map(l => [l.amountCents, l.baseAmountCents]), [[11_501, undefined], [-11_501, undefined]]);
});

test('BUG-10: lines that round apart still make a balanced elimination', () => {
  const plan = eliminate([between({ exchangeRate: 1.005, lines: [line('sales', -300, 'North'), line('cost', 100, 'South'), line('cost', 100, 'South'), line('cost', 100, 'South')] })]);
  const lines = (plan.entries[0].entry as unknown as Transaction).lines;
  assert.equal(lines.reduce((sum, l) => sum + l.amountCents, 0), 0);
  assert.equal(plan.quarantined.length, 0);
});

test('BUG-10: a voided elimination is posted again, under another id; a live one is not', () => {
  const source = between();
  const first = eliminate([source]).entries[0].entry as unknown as Transaction;
  assert.equal(eliminate([source, first]).entries.length, 0);
  const again = eliminate([source, { ...first, status: 'void' }]);
  assert.equal(again.entries.length, 1);
  assert.notEqual(again.entries[0].entryId, first.id);
});

test('BUG-11: one company however it is spelled, and a sale without its cost stays in the group', () => {
  const summary = (transactions: Transaction[]) => IntercompanyEliminationEngine.generateConsolidatedSummary(transactions, l => l.accountId === 'sales', l => l.accountId === 'cost', 'USD');
  const sale = makeTransaction({ id: 's', currency: 'USD', isIntercompany: true, lines: [line('sales', -5_000, 'North'), line('bank', 5_000, 'North')] });
  const other = makeTransaction({ id: 'o', currency: 'USD', lines: [line('sales', -100, 'north '), line('bank', 100, 'north ')] });
  const alone = summary([sale, other]);
  assert.deepEqual(alone.worldStatements.map(w => [w.world, w.totalRevenueCents]), [['North', 5_100]]);
  assert.deepEqual([alone.eliminatedTransferCents, alone.consolidatedRevenueCents], [0, 5_100]);
  // the buyer's side is there for a part of it: that part goes on both sides, so the profit does not move
  const part = summary([sale, makeTransaction({ id: 'b', currency: 'USD', isIntercompany: true, lines: [line('cost', 3_000, 'South'), line('bank', -3_000, 'South')] })]);
  assert.deepEqual([part.eliminatedTransferCents, part.consolidatedRevenueCents, part.consolidatedExpenseCents, part.consolidatedNetIncomeCents], [3_000, 2_000, 0, 2_000]);
  // a return is a credit on both sides
  const back = summary([makeTransaction({ id: 'r', currency: 'USD', lines: [line('sales', 700, 'North'), line('cost', -700, 'South')] })]);
  assert.deepEqual([back.consolidatedRevenueCents, back.consolidatedExpenseCents], [0, 0]);
});

test('BUG-16: a tax correction keeps the labels of the lines it corrects', () => {
  const invoice = { id: 'i', number: 'INV-1', status: 'sent', currency: 'USD', amountCents: 11_000, taxAmountCents: 1_000, items: [{ description: 'x', quantity: 1, unitPriceCents: 10_000, amountCents: 10_000 }], taxRate: 10 } as unknown as Invoice;
  const posted = makeTransaction({ id: 'p', currency: 'USD', metadata: { invoiceId: 'i', type: 'invoice-accrual' }, lines: [
    line('ar', 11_000, 'North'), line('sales', -10_100, 'North', { description: 'Sales Revenue for Invoice INV-1' }), line('stax', -900, undefined, { description: 'Sales tax collected on Invoice INV-1' }),
  ] });
  const [difference] = findTaxDifferences({ invoices: [invoice], bills: [], transactions: [posted], baseCurrency: 'USD' });
  assert.ok(difference, 'the difference is found');
  const { entry } = taxAdjustmentEntry(difference, '2026-05-01', { tax: { id: 'stax', name: 'Sales tax' }, offset: { id: 'sales', name: 'Sales' } });
  assert.deepEqual(entry!.lines.map(l => l.dimensions), [{ world: 'North' }, { world: 'North' }]);
  // the largest revenue line is the South's, most of the revenue is the North's: each company corrects its own part
  const revenue = (amountCents: number, world: string, accountId = 'sales') => line(accountId, amountCents, world, { description: 'Sales Revenue for Invoice INV-1' });
  const [mixed] = findTaxDifferences({ invoices: [invoice], bills: [], baseCurrency: 'USD', transactions: [{ ...posted, lines: [
    line('ar', 11_000, 'North'), revenue(-3_030, 'North'), revenue(-3_030, 'North', 'services'), revenue(-4_040, 'South'), line('stax', -540, 'North', { description: 'Sales tax collected on Invoice INV-1' }), line('stax', -360, 'South', { description: 'Sales tax collected on Invoice INV-1' }),
  ] }] });
  const shared = taxAdjustmentEntry(mixed, '2026-05-01').entry!.lines;
  assert.deepEqual(shared.map(l => [l.accountId, l.amountCents, l.dimensions?.world]), [['stax', -60, 'North'], ['sales', 60, 'North'], ['stax', -40, 'South'], ['sales', 40, 'South']]);
});

const receipt = { vendorName: 'Corner Shop', date: '2026-04-01', currency: 'USD', totalAmountCents: 1_250, taxAmountCents: 100, tipAmountCents: 200, discountAmountCents: 50, lines: [{ description: 'Paper', amountCents: 1_000, category: 'Office Supplies' }] };
const receiptAccounts = [makeChartAccount({ id: 'office', name: 'Office Supplies', type: 'expense' }), makeChartAccount({ id: 'tax', name: 'Sales Tax', type: 'expense' })];

test('BUG-17: every line of a receipt carries the labels given for all of it, and tax that is a cost reads as what was bought', () => {
  const lines = mapReceiptToCoordinates(receipt as never, receiptAccounts, undefined, { world: 'North', project: 'Roof' }, true);
  assert.equal(lines.length, 4);
  assert.deepEqual([...new Set(lines.map(l => `${l.dimensions?.world}/${l.dimensions?.project}`))], ['North/Roof']);
  const tax = lines.find(l => l.description === 'Sales Tax')!;
  assert.deepEqual([tax.accountId, tax.dimensions?.category], ['office', 'Office Supplies']);
  assert.equal(mapReceiptToCoordinates(receipt as never, receiptAccounts).find(l => l.description === 'Sales Tax')!.dimensions?.category, 'Taxes');
});

test('BUG-17: a receipt takes its company from the entry it is put on, and none is made up', () => {
  const lines = mapReceiptToCoordinates(receipt as never, receiptAccounts);
  assert.ok(lines.every(l => !l.dimensions?.world));
  const on = (...worlds: Array<string | undefined>) => keepCompany(lines, { lines: worlds.map(w => line('x', 1, w)) }, 'world').map(l => l.dimensions?.world);
  assert.deepEqual([...new Set(on('North', undefined))], ['North']);
  assert.deepEqual([...new Set(on('North', 'South'))], [undefined], 'two companies: nobody can say which');
  assert.equal(keepCompany(lines, undefined, 'world'), lines);
});

test('BUG-26: a budget dated to a quarter counts in the report and in the warnings', () => {
  const budget = { id: 'b', uid: 'u', targetType: 'account', targetId: 'cost', amountCents: 10_000, period: '2026-Q2', createdAt: '2026-01-01' } as SavedBudget;
  const months = ['2026-03', '2026-04', '2026-05', '2026-06'];
  const report = computeBudgetActual(budget, [cost], [], months.map(m => ({ id: m, label: m, startDate: `${m}-01`, endDate: `${m}-28` })), 'USD');
  assert.deepEqual(report!.columns.map(c => c.budgetCents), [0, 3_333, 3_333, 3_334]);
  assert.deepEqual(budgetPeriodMonths(budget, '2026-05'), ['2026-04', '2026-05', '2026-06']);
  assert.equal(budgetPeriodMonths(budget, '2026-07'), null);
});

test('BUG-30: a hand-made entry cannot say it belongs to a payment', () => {
  assert.equal(documentPostedByServer({ transactions: [{ metadata: { paymentId: 'pay-1' } }] }), 'Payments');
  assert.match(documentLinkEditRefusal({ metadata: {} }, { 'metadata.paymentId': 'pay-1' }) || '', /^Payments are saved/);
  assert.equal(documentLinkEditRefusal({ metadata: { paymentId: 'pay-1' } }, { metadata: { paymentId: 'pay-1', note: 'x' } }), null, 'what it carries already stays');
});

test('BUG-33: a customer and a supplier with the same id are two records', () => {
  const at = [...Array(30).keys()];
  const item = (stepId: string, recordId: object | null, dependencies: object[]) => ({ itemId: stepId, stepId, workspaceId: 'w', order: 0, recordId, dependencies });
  // thirty new customers, then thirty steps that need one of that id: a group holds fifty steps, and what belongs together stays together
  const steps = Object.fromEntries(at.flatMap(i => [[`bill${i}`, { version: '1', command: 'c', position: 30 + i }], [`party${i}`, { version: '1', command: 'c', position: i }]]));
  const firstGroup = (collectionId: string) => partitionGroups(
    [...at.map(i => item(`bill${i}`, null, [{ collectionId, id: `p${i}` }])), ...at.map(i => item(`party${i}`, { collectionId: 'customers', id: `p${i}` }, []))] as never, steps, [])[0].stepIds;
  assert.ok(!firstGroup('customers').includes('party29'), 'each customer brings the step that needs it');
  assert.ok(firstGroup('vendors').includes('party29'), 'nothing to bring: the customers go first');
});
