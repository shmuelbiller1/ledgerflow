/**
 * M-21 standard costing, step 2: a workspace that turns standard-cost posting on receives stock at the
 * item's standard and relieves it at the standard, with the difference (actual − standard) to a purchase-price
 * variance account; the inventory report values the stock at the standard. Parity first: with the setting off,
 * every figure is exactly what the books did before step 2.
 *
 * Worked figures (cents):
 *   Bill B-1 buys 10 chairs @ 5,000 (50,000; chair standard 4,000) and 5 tables @ 15,000 (75,000; no standard)
 *   standard off: Inventory 125,000 (50,000 + 75,000), no variance line, stock-in values 50,000 / 75,000
 *   standard on:  chairs 10 × 4,000 = 40,000, tables keep their 75,000 → Inventory 115,000;
 *                variance 125,000 − 115,000 = 10,000 (unfavourable) debited to the variance account;
 *                the entry balances: Dr Inventory 115,000 + Dr PPV 10,000 = Cr A/P 125,000
 *                metadata.stockIn carries the standard values (40,000 / 75,000), so the stock comes in at them
 *   a standard above the actual (chair 6,000): Inventory 60,000, variance −10,000 credited to PPV
 *   the sale of 4 chairs relieves 4 × 4,000 = 16,000 at standard (20,000 at the moving average without it)
 *   the inventory report: 10 chairs at 4,000 + 5 tables at 15,000 = 115,000, which the Inventory account agrees with
 */
import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { planStandardReceipt } from '../lib/billStock';
import { planInvoiceCogs } from '../services/invoiceCogs';
import { computeInventoryValuation } from '../server/reports/itemReports';
import { postBillLedger } from '../services/ledgerPost/billPosting';
import type { LedgerPostContext } from '../services/ledgerPost/postingCore';
import { workspaceStandardCostingCommand } from '../server/commands/workspaceSettings';
import type { ChartAccount, InventoryItem, Transaction, Workspace } from '../types';
import { commandHarness, owner, type CommandHarness } from './helpers/commandTestUtils';

const WS = 'ws-m21';
const OWNER = owner.uid;

const accounts = (): ChartAccount[] => ([
  { id: 'acc_inv', uid: OWNER, workspaceId: WS, name: 'Inventory', code: '1300', type: 'asset', category: 'Inventory', balanceCents: 0 },
  { id: 'acc_exp', uid: OWNER, workspaceId: WS, name: 'Operating Expense', code: '6000', type: 'expense', category: 'Expense', balanceCents: 0 },
  { id: 'acc_ap', uid: OWNER, workspaceId: WS, name: 'Accounts Payable', code: '2000', type: 'liability', category: 'Payables', balanceCents: 0 },
  { id: 'acc_cash', uid: OWNER, workspaceId: WS, name: 'Cash', code: '1000', type: 'asset', category: 'Cash', balanceCents: 0 },
  { id: 'acc_ppv', uid: OWNER, workspaceId: WS, name: 'Purchase Price Variance', code: '5200', type: 'expense', category: 'Expense', balanceCents: 0 },
]);

const items = (): InventoryItem[] => ([
  { id: 'chair', uid: OWNER, workspaceId: WS, name: 'Chair', sku: 'CH-1', quantityAtHand: 0, unitCostCents: 0, unitPriceCents: 30000, reorderPoint: 0, standardCostCents: 4000, createdAt: '2026-01-01T00:00:00.000Z' },
  { id: 'table', uid: OWNER, workspaceId: WS, name: 'Table', sku: 'TB-1', quantityAtHand: 0, unitCostCents: 0, unitPriceCents: 30000, reorderPoint: 0, createdAt: '2026-01-01T00:00:00.000Z' },
]);

/** the same items with the stock on hand (what the valuation report reads) */
const stockedItems = (): InventoryItem[] => items().map(i => ({ ...i, quantityAtHand: i.id === 'chair' ? 10 : 5, unitCostCents: i.id === 'chair' ? 5000 : 15000 }));

const billSplits = () => ([
  { amountCents: 50000, accountId: 'acc_inv', description: 'Chairs', itemId: 'chair', quantity: 10 },
  { amountCents: 75000, accountId: 'acc_inv', description: 'Tables', itemId: 'table', quantity: 5 },
]);

const billData = (splits = billSplits()) => ({
  id: 'bill_m21_1', workspaceId: WS, uid: OWNER, number: 'B-1', vendorId: 'v1', vendorName: 'Supplier',
  date: '2026-11-10', dueDate: '2026-12-10', status: 'pending' as const, currency: 'USD',
  amountCents: splits.reduce((s, x) => s + Number(x.amountCents), 0), splits,
});

const contextFor = (standardCosting?: { enabled: boolean; varianceAccountId: string }, captured: LedgerPostContext['capture'] = [], stock = items()): LedgerPostContext => ({
  accounts: accounts(),
  transactions: [] as Transaction[],
  workspaces: [{ id: WS, uid: OWNER, name: 'Standard Co', currency: 'USD', ...(standardCosting ? { standardCosting } : {}) } as Workspace],
  inventory: stock,
  capture: captured,
});

describe('M-21 step 2: receiving at standard', () => {
  test('the plan values each item at its standard and totals the variance', () => {
    const plan = planStandardReceipt([
      { itemId: 'chair', quantity: 10, valueCents: 50000, line: 0 },
      { itemId: 'table', quantity: 5, valueCents: 75000, line: 1 },
    ], items(), true);
    assert.deepEqual(plan!.entries.map(l => [l.itemId, l.valueCents]), [['chair', 40000], ['table', 75000]]);
    assert.equal(plan!.actualTotalCents, 125000);
    assert.equal(plan!.standardTotalCents, 115000);
    assert.equal(plan!.varianceCents, 10000);
    // off: the same lines, unchanged
    assert.equal(planStandardReceipt([{ itemId: 'chair', quantity: 10, valueCents: 50000, line: 0 }], items(), false), null);
  });

  test('a bill posts Inventory at the standard and the difference to the variance account', async () => {
    const captured: LedgerPostContext['capture'] = [];
    await postBillLedger('bill_m21_1', billData() as never, WS, OWNER, undefined, contextFor({ enabled: true, varianceAccountId: 'acc_ppv' }, captured));
    const [entry] = captured[0].txs;
    const lines = entry.lines;
    const inv = lines.filter(l => l.accountId === 'acc_inv');
    const ppv = lines.filter(l => l.accountId === 'acc_ppv');
    const ap = lines.filter(l => l.accountId === 'acc_ap');
    assert.equal(inv.reduce((s, l) => s + l.amountCents, 0), 115000);
    assert.equal(ppv.length, 1);
    assert.equal(ppv[0].amountCents, 10000, 'the stock cost more than planned: the variance is debited');
    assert.match(ppv[0].description || '', /Purchase price variance on Bill B-1/);
    assert.equal(ap[0].amountCents, -125000);
    assert.equal(lines.reduce((s, l) => s + l.amountCents, 0), 0, 'the entry balances');
    // the stock comes in at the standard values
    assert.deepEqual((entry.metadata?.stockIn as Array<{ itemId: string; quantity: number; valueCents: number }>)
      .map(l => [l.itemId, l.quantity, l.valueCents]), [['chair', 10, 40000], ['table', 5, 75000]]);
  });

  test('a standard above the actual credits the variance account', async () => {
    const captured: LedgerPostContext['capture'] = [];
    const splits = [{ amountCents: 50000, accountId: 'acc_inv', description: 'Chairs', itemId: 'chair', quantity: 10 }];
    const highStandard = items().map(i => (i.id === 'chair' ? { ...i, standardCostCents: 6000 } : i));
    await postBillLedger('bill_m21_2', { ...billData(splits), id: 'bill_m21_2', number: 'B-2' } as never, WS, OWNER, undefined, contextFor({ enabled: true, varianceAccountId: 'acc_ppv' }, captured, highStandard));
    const [entry] = captured[0].txs;
    const ppv = entry.lines.filter(l => l.accountId === 'acc_ppv');
    const inv = entry.lines.filter(l => l.accountId === 'acc_inv');
    assert.equal(ppv[0].amountCents, -10000, 'the stock cost less than planned: the variance is credited');
    assert.equal(inv[0].amountCents, 60000);
    assert.equal(entry.lines.reduce((s, l) => s + l.amountCents, 0), 0);
  });

  test('parity: with the setting off the bill posts exactly as before', async () => {
    const captured: LedgerPostContext['capture'] = [];
    await postBillLedger('bill_m21_3', billData() as never, WS, OWNER, undefined, contextFor(undefined, captured));
    const [entry] = captured[0].txs;
    const inv = entry.lines.filter(l => l.accountId === 'acc_inv');
    assert.equal(inv.reduce((s, l) => s + l.amountCents, 0), 125000);
    assert.equal(entry.lines.filter(l => l.accountId === 'acc_ppv').length, 0, 'no variance line');
    assert.deepEqual((entry.metadata?.stockIn as Array<{ itemId: string; valueCents: number }>)
      .map(l => [l.itemId, l.valueCents]), [['chair', 50000], ['table', 75000]]);
  });

  test('the sale relieves the stock at the standard when the workspace posts at standard', () => {
    const invoice = { id: 'inv_1', number: 'INV-1', items: [{ id: 'l1', itemId: 'chair', description: 'Chair', quantity: 4, rateCents: 9000, amountCents: 36000, accountId: '', unitCostCents: 5000 }] };
    const atStandard = planInvoiceCogs({
      invoiceId: 'inv_1', invoice, date: '2026-11-11', uid: OWNER, workspaceId: WS, baseCurrency: 'USD',
      inventoryAccount: accounts()[0], cogsAccount: accounts()[1], items: items(), postAtStandard: true,
    });
    assert.equal(atStandard.entries[0].totalAmountCents, 16000, '4 × 4,000, not 4 × 5,000');
    assert.equal(atStandard.entries[0].metadata.standard, true);
    const atAverage = planInvoiceCogs({
      invoiceId: 'inv_1', invoice, date: '2026-11-11', uid: OWNER, workspaceId: WS, baseCurrency: 'USD',
      inventoryAccount: accounts()[0], cogsAccount: accounts()[1], items: items(),
    });
    assert.equal(atAverage.entries[0].totalAmountCents, 20000, 'the moving average, as before');
  });

  test('each labelled line posts its own standard value, not a share of the standard total', async () => {
    // Codex review: two lines with different standards, one per project label. Rescaling the standard
    // total over the actual amounts would give each line 90 (100:100 of 180); each line keeps its own.
    const captured: LedgerPostContext['capture'] = [];
    const labelled = [
      { id: 'x', uid: OWNER, workspaceId: WS, name: 'Widget X', sku: 'X', quantityAtHand: 0, unitCostCents: 0, unitPriceCents: 0, reorderPoint: 0, standardCostCents: 80, createdAt: '2026-01-01T00:00:00.000Z' },
      { id: 'y', uid: OWNER, workspaceId: WS, name: 'Widget Y', sku: 'Y', quantityAtHand: 0, unitCostCents: 0, unitPriceCents: 0, reorderPoint: 0, standardCostCents: 100, createdAt: '2026-01-01T00:00:00.000Z' },
    ];
    const splits = [
      { amountCents: 100, accountId: 'acc_inv', description: 'X for project A', itemId: 'x', quantity: 1, dimensions: { project: 'A' } },
      { amountCents: 100, accountId: 'acc_inv', description: 'Y for project B', itemId: 'y', quantity: 1, dimensions: { project: 'B' } },
    ];
    await postBillLedger('bill_m21_labels', { ...billData(splits), id: 'bill_m21_labels', number: 'B-L' } as never, WS, OWNER, undefined, contextFor({ enabled: true, varianceAccountId: 'acc_ppv' }, captured, labelled));
    const [entry] = captured[0].txs;
    const inv = entry.lines.filter(l => l.accountId === 'acc_inv');
    assert.equal(inv.length, 2, 'one Inventory line per label');
    const byProject = Object.fromEntries(inv.map(l => [String(l.dimensions?.project), l.amountCents]));
    assert.equal(byProject['A'], 80, 'project A posts its own standard');
    assert.equal(byProject['B'], 100, 'project B posts its own standard');
    const ppv = entry.lines.filter(l => l.accountId === 'acc_ppv');
    assert.equal(ppv[0].amountCents, 20, 'variance is actual − standard (200 − 180)');
    assert.equal(entry.lines.reduce((s, l) => s + l.amountCents, 0), 0, 'the entry balances');
  });

  test('BUG-05: the price difference carries the label of the stock it came from', async () => {
    const chairs = (amountCents: number, quantity: number, location: string) => ({ amountCents, accountId: 'acc_inv', description: 'Chairs', itemId: 'chair', quantity, dimensions: { location } });
    const variance = async (...splits: ReturnType<typeof chairs>[]) => {
      const captured: LedgerPostContext['capture'] = [];
      await postBillLedger('bill_m21_1', billData(splits as never) as never, WS, OWNER, undefined, contextFor({ enabled: true, varianceAccountId: 'acc_ppv' }, captured));
      const { lines } = captured[0].txs[0];
      assert.equal(lines.reduce((sum, l) => sum + l.amountCents, 0), 0);
      return lines.filter(l => l.accountId === 'acc_ppv').map(l => [l.dimensions?.location, l.amountCents]).sort();
    };
    // 4 chairs at 50.00 and 6 at 45.00, standard 40.00
    assert.deepEqual(await variance(chairs(20_000, 4, 'north'), chairs(27_000, 6, 'south')), [['north', 4_000], ['south', 3_000]]);
    // one branch paid as much too little as the other paid too much: nothing in total, but not nothing for each
    assert.deepEqual(await variance(chairs(9_000, 2, 'north'), chairs(7_000, 2, 'south')), [['north', 1_000], ['south', -1_000]]);
  });

  test('a zero standard is not a standard: the line posts and reports at its actual cost', () => {
    const zeroStandard = [{ id: 'free', uid: OWNER, workspaceId: WS, name: 'Freebie', sku: 'F', quantityAtHand: 0, unitCostCents: 0, unitPriceCents: 0, reorderPoint: 0, standardCostCents: 0, createdAt: '2026-01-01T00:00:00.000Z' }];
    const plan = planStandardReceipt([{ itemId: 'free', quantity: 10, valueCents: 5000, line: 0 }], zeroStandard, true);
    assert.equal(plan!.entries[0].valueCents, 5000, 'the receipt posts the actual value');
    // and a sale of it relieves stock at the moving average, not at zero (Codex review: a zero standard
    // used to drop the whole cost-of-goods entry and the quantity movement)
    const invoice = { id: 'inv_free', number: 'INV-F', items: [{ id: 'l1', itemId: 'free', description: 'Freebie', quantity: 4, rateCents: 0, amountCents: 0, accountId: '', unitCostCents: 500 }] };
    const cogs = planInvoiceCogs({
      invoiceId: 'inv_free', invoice, date: '2026-11-11', uid: OWNER, workspaceId: WS, baseCurrency: 'USD',
      inventoryAccount: accounts()[0], cogsAccount: accounts()[1], items: zeroStandard, postAtStandard: true,
    });
    assert.equal(cogs.entries.length, 1, 'the cost of goods is posted at the actual cost');
    assert.equal(cogs.entries[0].totalAmountCents, 2000);
  });

  test('the receipt keeps the actual cost beside the standard value it posts at', () => {
    const plan = planStandardReceipt([{ itemId: 'chair', quantity: 10, valueCents: 50000, line: 0 }], items(), true);
    assert.equal(plan!.entries[0].valueCents, 40000, 'the books carry the standard');
    assert.equal(plan!.entries[0].actualValueCents, 50000, 'the actual basis is kept for the average cost and the variance report');
  });

  test('the inventory report values the stock at the standard and agrees with the books', () => {
    const asPosted = [{ id: 'tx_1', workspaceId: WS, date: '2026-11-10', status: 'completed' as const, totalAmountCents: 125000, lines: [
      { accountId: 'acc_inv', amountCents: 115000 },
      { accountId: 'acc_ppv', amountCents: 10000 },
      { accountId: 'acc_ap', amountCents: -125000 },
    ] } as Transaction];
    const atStandard = computeInventoryValuation(stockedItems(), accounts(), asPosted, undefined, true, 'USD');
    assert.equal(atStandard.totalValueCents, 115000);
    assert.equal(atStandard.ledgerValueCents, 115000);
    assert.equal(atStandard.differenceCents, 0);
    const atAverage = computeInventoryValuation(stockedItems(), accounts(), asPosted, undefined, false, 'USD');
    assert.equal(atAverage.totalValueCents, 125000);
    assert.equal(atAverage.differenceCents, 10000, 'the stock list and the books disagree by the variance');
  });
});

describe('M-21 step 2: the workspace setting', () => {
  let harness: CommandHarness;

  before(async () => {
    harness = await commandHarness({
      commands: [workspaceStandardCostingCommand],
      workspaceId: WS,
      seed(db) {
        db.seed(`workspaces/${WS}`, { uid: OWNER, members: [OWNER, 'viewer-1'], currency: 'USD', roles: { 'viewer-1': 'viewer' } });
        for (const a of accounts()) db.seed(`chartAccounts/${a.id}`, a as unknown as Record<string, unknown>);
      },
    });
  });

  after(async () => { await harness.close(); });

  test('turning it on stores the setting, and needs the variance account in the chart', async () => {
    const ok = await harness.run(OWNER, 'workspace.standardcosting', { enabled: true, varianceAccountId: 'acc_ppv' });
    assert.equal(ok.status, 200);
    const ws = harness.db.read(`workspaces/${WS}`) as Record<string, unknown>;
    assert.deepEqual(ws.standardCosting, { enabled: true, varianceAccountId: 'acc_ppv' });

    const missing = await harness.run(OWNER, 'workspace.standardcosting', { enabled: true });
    assert.equal(missing.status, 400);
    const notInChart = await harness.run(OWNER, 'workspace.standardcosting', { enabled: true, varianceAccountId: 'acc_nope' });
    assert.equal(notInChart.status, 400);
  });

  test('turning it on is refused while stock is on hand at a cost other than its standard', async () => {
    await harness.run(OWNER, 'workspace.standardcosting', { enabled: false });
    harness.db.seed(`inventory/drifted`, {
      uid: OWNER, workspaceId: WS, name: 'Drifted', sku: 'DR', itemType: 'stock',
      quantityAtHand: 10, unitCostCents: 500, standardCostCents: 400,
    });
    const refused = await harness.run(OWNER, 'workspace.standardcosting', { enabled: true, varianceAccountId: 'acc_ppv' });
    assert.equal(refused.status, 409);
    // reconciling the stock (its cost now matches the standard) lets the transition through
    harness.db.seed(`inventory/drifted`, { uid: OWNER, workspaceId: WS, name: 'Drifted', sku: 'DR', itemType: 'stock', quantityAtHand: 10, unitCostCents: 400, standardCostCents: 400 });
    const ok = await harness.run(OWNER, 'workspace.standardcosting', { enabled: true, varianceAccountId: 'acc_ppv' });
    assert.equal(ok.status, 200);
  });

  test('turning it off is refused while stock is on hand at a cost other than its standard', async () => {
    // the setting is on and the stock was received under it; switching it off would leave the carrying
    // basis (the standard) behind the actual cost the books now hold, so the transition is refused (409)
    await harness.run(OWNER, 'workspace.standardcosting', { enabled: true, varianceAccountId: 'acc_ppv' });
    harness.db.seed(`inventory/drifted`, {
      uid: OWNER, workspaceId: WS, name: 'Drifted', sku: 'DR', itemType: 'stock',
      quantityAtHand: 10, unitCostCents: 500, standardCostCents: 400,
    });
    const refused = await harness.run(OWNER, 'workspace.standardcosting', { enabled: false });
    assert.equal(refused.status, 409);
    // with the stock's cost matching its standard, turning the setting off is allowed
    harness.db.seed(`inventory/drifted`, { uid: OWNER, workspaceId: WS, name: 'Drifted', sku: 'DR', itemType: 'stock', quantityAtHand: 10, unitCostCents: 400, standardCostCents: 400 });
    const ok = await harness.run(OWNER, 'workspace.standardcosting', { enabled: false });
    assert.equal(ok.status, 200);
  });

  test('a viewer cannot change it', async () => {
    const denied = await harness.run('viewer-1', 'workspace.standardcosting', { enabled: false });
    assert.equal(denied.status, 403);
  });
});
