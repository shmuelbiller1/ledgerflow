/**
 * BF-05 phases 2, 3, and 4: supplier-owned consignment locations (`from-supplier`),
 * non-posting receive/return moves (`inventory.consignmentMove`), sale accrual
 * (`Dr Cost of Goods Sold / Cr Consignment payable (accrued)`), vendor settlement
 * draft + variance-only bill posting (`Dr Consignment payable (accrued) / Cr A/P` + COGS delta),
 * and Phase 4 retirement of legacy `InventoryItem.consignment`.
 *
 * Hand-checked worked figures (docs/design/BF-05-consignment-stock.md lines 122–135):
 *   1. EUR (2 dec): receive 20 × €22.00 (2,200c) -> Inventory €0.00, COGS €0.00, Accrued €0.00, A/P €0.00.
 *      Sell 6 × €35.00 (€210.00 = 21,000c) -> Dr A/R +21,000 / Cr Sales -21,000 AND
 *      Dr COGS +13,200 (€132.00) / Cr Consignment payable (accrued) -13,200; owned Inventory stays €0.00.
 *      Return 4 unsold -> 10 consigned units left, zero GL entries.
 *      Settle at €22.00/u (13,200c) -> Dr Accrued +13,200 / Cr A/P -13,200, zero extra COGS (total COGS €132.00).
 *      Settle at €21.00/u (12,600c) -> Dr Accrued +13,200 / Cr COGS -600 / Cr A/P -12,600 (total COGS €126.00).
 *   2. JPY (0 dec): receive 20 × ¥2,200, sell 6 × ¥3,500 (¥21,000) -> Accrued ¥13,200;
 *      settle at ¥2,300/u (¥13,800) -> Dr Accrued +13,200 / Dr COGS +600 / Cr A/P -13,800 (total COGS ¥13,800).
 *   3. KWD (3 dec): receive 20 × KWD 22.000 (22,000 fils), sell 6 -> Accrued 132,000 fils;
 *      settle at KWD 21.500/u (129,000 fils) -> Dr Accrued +132,000 / Cr COGS -3,000 / Cr A/P -129,000.
 *   4. Cross-currency FX:
 *      - EUR 2,200c × 6 = €132.00 in USD books at 1.10 -> accrued 14,520c ($145.20); settled at 1.15 -> 15,180c ($151.80), COGS delta +660c.
 *      - JPY ¥2,200 × 6 = ¥13,200 in USD books at 0.0067 -> minorUnitRate 0.67 -> accrued 8,844c ($88.44).
 */
import './helpers/dom';
import assert from 'node:assert/strict';

process.env.SYSTEM_SALT ||= 'bf05-test-salt-0123456789abcdef';
import { afterEach, describe, it } from 'node:test';
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryDb, commandHarness, fakeRequest, owner, runnerDependencies, seedWorkspace } from './helpers/commandTestUtils';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { resetStockMovesReadyForTests } from '../server/services/stockMoveService';
import { dimensionNodeCommand } from '../server/commands/dimensions';
import { billCreateCommand, billUpdateCommand, invoiceCreateCommand, invoiceUpdateCommand } from '../server/commands/documents';
import { inventoryConsignmentMoveCommand, inventoryTransferCommand } from '../areas/stock/commands/inventoryFlow';
import { inventoryAsOf } from '../lib/inventoryAsOf';
import { valuationByLocation } from '../areas/stock/domain/stockValuation';
import { checkStockAgainstBooks } from '../areas/stock/domain/stockInvariants';
import { itemDetails, type StockMove } from '../lib/stockMoves';
import { lineAmount, isPostable } from '../lib/txFilters';
import {
  CONSIGNMENT_ACCRUED_ACCOUNT_ID,
  buildConsignmentSettlementDraftBill,
  consignorLocationRows,
  unsettledConsignmentSales,
  validateConsignmentSettlement,
} from '../lib/consignmentStock';
import InventoryItemDialog from '../areas/stock/ui/InventoryItemDialog';
import ConsignmentStockPanel from '../areas/stock/ui/ConsignmentStockPanel';
import { setComponentWorkspace } from './helpers/componentFixtures';
import type { ChartAccount, DimensionNode, InventoryItem, Transaction } from '../types';

function seedBooks(db: MemoryDb, workspaceId: string, baseCurrency: string) {
  resetStockMovesReadyForTests();
  Object.assign(db, { tablesExist: async () => true });
  seedWorkspace(db, workspaceId, {
    currency: baseCurrency,
    defaultCurrency: baseCurrency,
  });
  const accounts: Array<Partial<ChartAccount> & { id: string; name: string; type: ChartAccount['type']; code: string }> = [
    { id: `${workspaceId}_cash`, name: 'Cash & Cash Equivalents', type: 'asset', category: 'Cash & Cash Equivalents', code: '1000' },
    { id: `${workspaceId}_ar`, name: 'Accounts Receivable', type: 'asset', category: 'Current Assets', code: '1100' },
    { id: `${workspaceId}_inv`, name: 'Inventory', type: 'asset', category: 'Current Assets', code: '1400' },
    { id: `${workspaceId}_ap`, name: 'Accounts Payable', type: 'liability', category: 'Current Liabilities', code: '2000' },
    { id: `${workspaceId}_sales`, name: 'Sales Revenue', type: 'revenue', category: 'Revenue', code: '4000' },
    { id: `${workspaceId}_cogs`, name: 'Cost of Goods Sold', type: 'expense', category: 'Cost of Goods Sold', code: '5000' },
    { id: `${workspaceId}_exp`, name: 'Operating Expense', type: 'expense', category: 'Expenses', code: '6000' },
  ];
  for (const a of accounts) {
    db.seed(`chartAccounts/${a.id}`, { ...a, workspaceId, uid: owner.uid, balanceCents: 0 });
  }
  db.seed(`vendors/${workspaceId}_v1`, { id: `${workspaceId}_v1`, workspaceId, name: 'Milan Consignor SRL' });
  db.seed(`customers/${workspaceId}_c1`, { id: `${workspaceId}_c1`, workspaceId, name: 'Paris Boutique SAS' });
  db.seed(`inventory/${workspaceId}_itemX`, {
    id: `${workspaceId}_itemX`,
    workspaceId,
    uid: owner.uid,
    name: 'Silk Scarf',
    sku: 'SCARF-X',
    quantityAtHand: 0,
    unitCostCents: 0,
    unitPriceCents: 3_500,
    reorderPoint: 0,
  });
}

async function allCollection<T>(db: MemoryDb, collection: string, workspaceId: string): Promise<T[]> {
  const snap = await db.collection(collection).where('workspaceId', '==', workspaceId).get();
  return snap.docs.map(d => ({ id: d.id, ...(d.data() as unknown as T) }));
}

function accountBalance(txs: Transaction[], accountId: string, baseCurrency: string): number {
  const reversed = new Set(
    txs
      .filter(t => t.metadata?.isReversal)
      .map(t => String(t.metadata?.reversesTxId || t.metadata?.reversedTransactionId || '')),
  );
  let sum = 0;
  for (const tx of txs) {
    if (!isPostable(tx) || tx.metadata?.isReversal || reversed.has(tx.id)) continue;
    for (const line of tx.lines || []) {
      if (line.accountId === accountId) sum += lineAmount(line, tx, baseCurrency);
    }
  }
  return sum;
}

describe('BF-05 phases 2 & 3: EUR worked consignment lifecycle (receive -> sell -> return -> settle)', () => {
  it('matches every worked figure in docs/design/BF-05-consignment-stock.md for both exact and variance settlement', async () => {
    const ws = 'ws-bf05-eur';
    const db = new MemoryDb();
    seedBooks(db, ws, 'EUR');

    const run = (definition: Parameters<typeof runRegisteredCommand>[1]['definition'], input: unknown) =>
      runRegisteredCommand(fakeRequest(owner, input), { definition, workspaceId: ws, input }, runnerDependencies(db));

    // 1. Mark LOC-SUPP as a consignor location (agreed unit cost €22.00 = 2_200 EUR cents)
    const locRes = await run(dimensionNodeCommand, {
      node: {
        id: 'LOC-SUPP',
        dimensionId: 'location',
        description: 'Supplier Rack Milan',
        status: 'active',
        consignment: {
          kind: 'from-supplier',
          vendorId: `${ws}_v1`,
          unitCost: { cents: 2_200, currency: 'EUR' },
        },
      },
    });
    assert.equal(locRes.ok, true);

    // 2. Receive 20 units -> zero GL entries, owned InventoryItem.quantityAtHand = 0, owned stock invariants = 0
    const recvRes = await run(inventoryConsignmentMoveCommand, {
      direction: 'receive',
      itemId: `${ws}_itemX`,
      locationId: 'LOC-SUPP',
      quantity: 20,
      date: '2026-11-01',
      note: 'Autumn rack delivery',
    });
    assert.equal(recvRes.ok, true);
    assert.equal((await allCollection<Transaction>(db, 'transactions', ws)).length, 0);
    assert.equal((db.read(`inventory/${ws}_itemX`) as unknown as InventoryItem).quantityAtHand, 0);

    const movesAfterRecv = await allCollection<StockMove>(db, 'stockMoves', ws);
    const accountsAfterRecv = await allCollection<ChartAccount>(db, 'chartAccounts', ws);
    const itemsAfterRecv = await allCollection<InventoryItem>(db, 'inventory', ws);
    const toToday = itemDetails(movesAfterRecv, '0000-01-01', '2026-12-31');
    assert.equal(inventoryAsOf({ asOf: '2026-11-01', items: itemsAfterRecv, toToday }).knownValueCents, 0);
    assert.equal(valuationByLocation({ asOf: '2026-11-01', items: itemsAfterRecv, toToday }).knownValueCents, 0);
    assert.equal(
      checkStockAgainstBooks({ asOf: '2026-11-01', moves: movesAfterRecv, entries: [], accounts: accountsAfterRecv, currency: 'EUR' }).differenceCents,
      0,
    );

    // 3. Sell 6 units at €35.00 (€210.00 = 21_000c) from LOC-SUPP
    const invRes = await run(invoiceCreateCommand, {
      invoice: {
        id: `${ws}_inv1`,
        customerId: `${ws}_c1`,
        customerName: 'Paris Boutique SAS',
        number: 'INV-BF05-1',
        amountCents: 21_000,
        currency: 'EUR',
        date: '2026-11-05',
        dueDate: '2026-12-05',
        status: 'sent',
        items: [{
          id: 'l-1',
          itemId: `${ws}_itemX`,
          description: 'Silk Scarf',
          quantity: 6,
          rateCents: 3_500,
          amountCents: 21_000,
          accountId: `${ws}_sales`,
          dimensions: { location: 'LOC-SUPP' },
        }],
      },
    });
    assert.equal(invRes.ok, true, !invRes.ok ? ((invRes.error as Error)?.stack || invRes.message) : '');

    const accruedAccId = CONSIGNMENT_ACCRUED_ACCOUNT_ID(ws);
    assert.ok(db.read(`chartAccounts/${accruedAccId}`), 'Consignment payable (accrued) created lazily on commit');

    const txsAfterSale = await allCollection<Transaction>(db, 'transactions', ws);
    assert.equal(accountBalance(txsAfterSale, `${ws}_ar`, 'EUR'), 21_000);
    assert.equal(accountBalance(txsAfterSale, `${ws}_sales`, 'EUR'), -21_000);
    assert.equal(accountBalance(txsAfterSale, `${ws}_cogs`, 'EUR'), 13_200); // 6 × €22.00 = €132.00
    assert.equal(accountBalance(txsAfterSale, accruedAccId, 'EUR'), -13_200); // Cr Consignment payable (accrued) €132.00
    assert.equal(accountBalance(txsAfterSale, `${ws}_inv`, 'EUR'), 0); // Owned Inventory untouched
    assert.equal((db.read(`inventory/${ws}_itemX`) as unknown as InventoryItem).quantityAtHand, 0);

    // 4. Return 4 unsold units -> 10 consigned units left, zero new GL entries
    const retRes = await run(inventoryConsignmentMoveCommand, {
      direction: 'return',
      itemId: `${ws}_itemX`,
      locationId: 'LOC-SUPP',
      quantity: 4,
      date: '2026-11-08',
    });
    assert.equal(retRes.ok, true);
    assert.equal((await allCollection<Transaction>(db, 'transactions', ws)).length, txsAfterSale.length);

    // Over-return (> 10 remaining) is refused 409
    const overRet = await run(inventoryConsignmentMoveCommand, {
      direction: 'return',
      itemId: `${ws}_itemX`,
      locationId: 'LOC-SUPP',
      quantity: 11,
      date: '2026-11-09',
    });
    assert.equal(overRet.ok, false);
    if (!overRet.ok) assert.equal(overRet.status, 409);

    const nodes = await allCollection<DimensionNode>(db, 'dimensionNodes', ws);
    const movesAfterRet = await allCollection<StockMove>(db, 'stockMoves', ws);
    const cRows = consignorLocationRows({
      items: itemsAfterRecv,
      moves: movesAfterRet,
      nodes,
      vendors: [{ id: `${ws}_v1`, name: 'Milan Consignor SRL' }],
      baseCurrency: 'EUR',
    });
    assert.equal(cRows.length, 1);
    assert.equal(cRows[0].quantity, 10); // 20 - 6 - 4 = 10
    assert.equal(cRows[0].valueCents, 22_000); // 10 × €22.00 = €220.00

    // 5. Build settlement draft bill for LOC-SUPP -> zero GL entries while draft
    const unsettled = unsettledConsignmentSales({
      transactions: txsAfterSale,
      bills: [],
      locationId: 'LOC-SUPP',
    });
    assert.equal(unsettled.length, 1);
    assert.equal(unsettled[0].units, 6);
    assert.equal(unsettled[0].accruedBaseCents, 13_200);

    const draftBill = buildConsignmentSettlementDraftBill({
      workspaceId: ws,
      location: nodes[0],
      unsettledSales: unsettled,
      date: '2026-11-15',
      dueDate: '2026-12-15',
      baseCurrency: 'EUR',
    });
    assert.equal(draftBill.status, 'draft');
    assert.equal(draftBill.amountCents, 13_200);

    const draftBillRes = await run(billCreateCommand, {
      bill: { ...draftBill, id: `${ws}_settle_a` },
    });
    assert.equal(draftBillRes.ok, true);
    assert.equal((await allCollection<Transaction>(db, 'transactions', ws)).length, txsAfterSale.length, 'draft settlement posts zero GL');

    // Double-settlement of the same saleTxIds is refused 409 even while first bill is draft
    const dupRes = await run(billCreateCommand, {
      bill: { ...draftBill, id: `${ws}_settle_dup`, number: 'SET-DUP' },
    });
    assert.equal(dupRes.ok, false);
    if (!dupRes.ok) assert.equal(dupRes.status, 409);

    // 6a. Case A: approve settlement bill at exact agreed cost (€22.00/u = 13_200c) -> zero extra COGS
    const approveA = await run(billUpdateCommand, {
      id: `${ws}_settle_a`,
      data: { status: 'unpaid', amountCents: 13_200 },
    });
    assert.equal(approveA.ok, true, JSON.stringify(approveA));

    const txsAfterSettleA = await allCollection<Transaction>(db, 'transactions', ws);
    assert.equal(accountBalance(txsAfterSettleA, accruedAccId, 'EUR'), 0); // Accrued liability cleared
    assert.equal(accountBalance(txsAfterSettleA, `${ws}_ap`, 'EUR'), -13_200); // Cr A/P €132.00
    assert.equal(accountBalance(txsAfterSettleA, `${ws}_cogs`, 'EUR'), 13_200); // Still €132.00 (no double COGS!)
    assert.equal(accountBalance(txsAfterSettleA, `${ws}_inv`, 'EUR'), 0);

    // 6b. Case B: void Case A bill (restoring accrued liability) and settle at €21.00/u (12_600c -> -600c COGS delta)
    const voidA = await run(billUpdateCommand, {
      id: `${ws}_settle_a`,
      data: { status: 'void' },
    });
    assert.equal(voidA.ok, true);
    const txsAfterVoidA = await allCollection<Transaction>(db, 'transactions', ws);
    assert.equal(accountBalance(txsAfterVoidA, accruedAccId, 'EUR'), -13_200);
    assert.equal(accountBalance(txsAfterVoidA, `${ws}_ap`, 'EUR'), 0);

    const settleBRes = await run(billCreateCommand, {
      bill: {
        ...draftBill,
        id: `${ws}_settle_b`,
        number: 'SET-BF05-B',
        status: 'unpaid',
        amountCents: 12_600, // 6 × €21.00 = €126.00
      },
    });
    assert.equal(settleBRes.ok, true);
    const txsAfterSettleB = await allCollection<Transaction>(db, 'transactions', ws);
    assert.equal(accountBalance(txsAfterSettleB, accruedAccId, 'EUR'), 0);
    assert.equal(accountBalance(txsAfterSettleB, `${ws}_ap`, 'EUR'), -12_600);
    assert.equal(accountBalance(txsAfterSettleB, `${ws}_cogs`, 'EUR'), 12_600); // 13_200 + (-600) = €126.00
    assert.equal(accountBalance(txsAfterSettleB, `${ws}_inv`, 'EUR'), 0);
    void accountsAfterRecv;
  });
});

describe('BF-05 phases 2 & 3: multi-currency (JPY 0-dec, KWD 3-dec, FX EUR->USD & JPY->USD) and boundary refusals', () => {
  it('computes exact minor units in JPY (0 dec) and KWD (3 dec) without 2-decimal drift', async () => {
    for (const cfg of [
      { code: 'JPY', unitCost: 2_200, saleRate: 3_500, saleTotal: 21_000, accrued: 13_200, settleTotal: 13_800, finalCogs: 13_800 },
      { code: 'KWD', unitCost: 22_000, saleRate: 35_000, saleTotal: 210_000, accrued: 132_000, settleTotal: 129_000, finalCogs: 129_000 },
    ]) {
      const ws = `ws-bf05-${cfg.code.toLowerCase()}`;
      const db = new MemoryDb();
      seedBooks(db, ws, cfg.code);
      const run = (definition: Parameters<typeof runRegisteredCommand>[1]['definition'], input: unknown) =>
        runRegisteredCommand(fakeRequest(owner, input), { definition, workspaceId: ws, input }, runnerDependencies(db));

      await run(dimensionNodeCommand, {
        node: {
          id: 'LOC-SUPP',
          dimensionId: 'location',
          description: `Rack ${cfg.code}`,
          status: 'active',
          consignment: { kind: 'from-supplier', vendorId: `${ws}_v1`, unitCost: { cents: cfg.unitCost, currency: cfg.code } },
        },
      });
      await run(inventoryConsignmentMoveCommand, {
        direction: 'receive',
        itemId: `${ws}_itemX`,
        locationId: 'LOC-SUPP',
        quantity: 20,
        date: '2026-11-01',
      });
      const sale = await run(invoiceCreateCommand, {
        invoice: {
          id: `${ws}_inv1`,
          customerId: `${ws}_c1`,
          number: `INV-${cfg.code}-1`,
          amountCents: cfg.saleTotal,
          currency: cfg.code,
          date: '2026-11-05',
          dueDate: '2026-12-05',
          status: 'sent',
          items: [{
            id: 'l-1',
            itemId: `${ws}_itemX`,
            description: 'Silk Scarf',
            quantity: 6,
            rateCents: cfg.saleRate,
            amountCents: cfg.saleTotal,
            accountId: `${ws}_sales`,
            dimensions: { location: 'LOC-SUPP' },
          }],
        },
      });
      assert.equal(sale.ok, true);

      const txs1 = await allCollection<Transaction>(db, 'transactions', ws);
      const accruedId = CONSIGNMENT_ACCRUED_ACCOUNT_ID(ws);
      assert.equal(accountBalance(txs1, `${ws}_cogs`, cfg.code), cfg.accrued);
      assert.equal(accountBalance(txs1, accruedId, cfg.code), -cfg.accrued);

      const nodes = await allCollection<DimensionNode>(db, 'dimensionNodes', ws);
      const unsettled = unsettledConsignmentSales({ transactions: txs1, bills: [], locationId: 'LOC-SUPP' });
      const draft = buildConsignmentSettlementDraftBill({
        workspaceId: ws,
        location: nodes[0],
        unsettledSales: unsettled,
        date: '2026-11-15',
        dueDate: '2026-12-15',
        baseCurrency: cfg.code,
      });
      const settled = await run(billCreateCommand, {
        bill: { ...draft, id: `${ws}_settle1`, status: 'unpaid', amountCents: cfg.settleTotal },
      });
      assert.equal(settled.ok, true, JSON.stringify(settled));

      const txs2 = await allCollection<Transaction>(db, 'transactions', ws);
      assert.equal(accountBalance(txs2, accruedId, cfg.code), 0);
      assert.equal(accountBalance(txs2, `${ws}_cogs`, cfg.code), cfg.finalCogs);
      assert.equal(accountBalance(txs2, `${ws}_ap`, cfg.code), -cfg.settleTotal);
    }
  });

  it('converts foreign consignor terms via minorUnitRate (EUR->USD & JPY->USD) and posts FX delta to COGS on settlement', async () => {
    const ws = 'ws-bf05-fx';
    const db = new MemoryDb();
    seedBooks(db, ws, 'USD');
    const run = (definition: Parameters<typeof runRegisteredCommand>[1]['definition'], input: unknown) =>
      runRegisteredCommand(fakeRequest(owner, input), { definition, workspaceId: ws, input }, runnerDependencies(db));

    // EUR 2,200c × 6 = €132.00 at 1.10 USD/EUR -> 14,520 USD cents ($145.20); settled at 1.15 -> 15,180c (+660c COGS)
    await run(dimensionNodeCommand, {
      node: {
        id: 'LOC-EUR',
        dimensionId: 'location',
        description: 'Euro Rack',
        status: 'active',
        consignment: { kind: 'from-supplier', vendorId: `${ws}_v1`, unitCost: { cents: 2_200, currency: 'EUR' } },
      },
    });
    await run(inventoryConsignmentMoveCommand, { direction: 'receive', itemId: `${ws}_itemX`, locationId: 'LOC-EUR', quantity: 10, date: '2026-11-01' });
    const eurSale = await run(invoiceCreateCommand, {
      invoice: {
        id: `${ws}_inv_eur`,
        customerId: `${ws}_c1`,
        number: 'INV-EUR-FX',
        amountCents: 21_000,
        currency: 'EUR',
        exchangeRate: 1.1,
        date: '2026-11-05',
        dueDate: '2026-12-05',
        status: 'sent',
        items: [{
          id: 'l-1',
          itemId: `${ws}_itemX`,
          description: 'Silk Scarf',
          quantity: 6,
          rateCents: 3_500,
          amountCents: 21_000,
          accountId: `${ws}_sales`,
          dimensions: { location: 'LOC-EUR' },
        }],
      },
    });
    assert.equal(eurSale.ok, true);
    const accruedId = CONSIGNMENT_ACCRUED_ACCOUNT_ID(ws);
    const txsAfterEurSale = await allCollection<Transaction>(db, 'transactions', ws);
    assert.equal(accountBalance(txsAfterEurSale, `${ws}_cogs`, 'USD'), 14_520);
    assert.equal(accountBalance(txsAfterEurSale, accruedId, 'USD'), -14_520);

    const nodes = await allCollection<DimensionNode>(db, 'dimensionNodes', ws);
    const eurUnsettled = unsettledConsignmentSales({ transactions: txsAfterEurSale, bills: [], locationId: 'LOC-EUR' });
    const eurDraft = buildConsignmentSettlementDraftBill({
      workspaceId: ws,
      location: nodes.find(n => n.id === 'LOC-EUR')!,
      unsettledSales: eurUnsettled,
      date: '2026-11-15',
      dueDate: '2026-12-15',
      baseCurrency: 'USD',
    });
    const eurSettled = await run(billCreateCommand, {
      bill: { ...eurDraft, id: `${ws}_settle_eur`, status: 'unpaid', currency: 'EUR', exchangeRate: 1.15, amountCents: 13_200 },
    });
    assert.equal(eurSettled.ok, true);
    const txsAfterEurSettle = await allCollection<Transaction>(db, 'transactions', ws);
    assert.equal(accountBalance(txsAfterEurSettle, accruedId, 'USD'), 0);
    assert.equal(accountBalance(txsAfterEurSettle, `${ws}_cogs`, 'USD'), 15_180); // 14,520 + 660 FX delta
    assert.equal(accountBalance(txsAfterEurSettle, `${ws}_ap`, 'USD'), -15_180);

    // JPY ¥2,200 × 6 = ¥13,200 in USD books at 0.0067 USD/JPY -> minorUnitRate = 0.67 -> 8,844 USD cents ($88.44)
    await run(dimensionNodeCommand, {
      node: {
        id: 'LOC-JPY',
        dimensionId: 'location',
        description: 'Tokyo Rack',
        status: 'active',
        consignment: { kind: 'from-supplier', vendorId: `${ws}_v1`, unitCost: { cents: 2_200, currency: 'JPY' } },
      },
    });
    await run(inventoryConsignmentMoveCommand, { direction: 'receive', itemId: `${ws}_itemX`, locationId: 'LOC-JPY', quantity: 10, date: '2026-11-01' });
    const jpySale = await run(invoiceCreateCommand, {
      invoice: {
        id: `${ws}_inv_jpy`,
        customerId: `${ws}_c1`,
        number: 'INV-JPY-FX',
        amountCents: 21_000,
        currency: 'JPY',
        exchangeRate: 0.0067,
        date: '2026-11-06',
        dueDate: '2026-12-06',
        status: 'sent',
        items: [{
          id: 'l-1',
          itemId: `${ws}_itemX`,
          description: 'Silk Scarf',
          quantity: 6,
          rateCents: 3_500,
          amountCents: 21_000,
          accountId: `${ws}_sales`,
          dimensions: { location: 'LOC-JPY' },
        }],
      },
    });
    assert.equal(jpySale.ok, true);
    const txsAfterJpySale = await allCollection<Transaction>(db, 'transactions', ws);
    assert.equal(accountBalance(txsAfterJpySale, accruedId, 'USD'), -8_844);
  });

  it('refuses missing agreed cost on sale, purchase bills into consignor locations, stock.transfer, and archiving while holding stock', async () => {
    const ws = 'ws-bf05-guards';
    const db = new MemoryDb();
    seedBooks(db, ws, 'USD');
    const run = (definition: Parameters<typeof runRegisteredCommand>[1]['definition'], input: unknown) =>
      runRegisteredCommand(fakeRequest(owner, input), { definition, workspaceId: ws, input }, runnerDependencies(db));

    // Consignor location WITHOUT unitCost
    await run(dimensionNodeCommand, {
      node: {
        id: 'LOC-NO-COST',
        dimensionId: 'location',
        description: 'Unpriced Rack',
        status: 'active',
        consignment: { kind: 'from-supplier', vendorId: `${ws}_v1` },
      },
    });
    await run(dimensionNodeCommand, {
      node: { id: 'MAIN', dimensionId: 'location', description: 'Main Warehouse', status: 'active' },
    });
    await run(inventoryConsignmentMoveCommand, {
      direction: 'receive',
      itemId: `${ws}_itemX`,
      locationId: 'LOC-NO-COST',
      quantity: 5,
      date: '2026-11-01',
    });

    // Invoice sale from LOC-NO-COST refuses with "Set the agreed cost on the consignor location first"
    const noCostSale = await run(invoiceCreateCommand, {
      invoice: {
        customerId: `${ws}_c1`,
        number: 'INV-NOCOST',
        amountCents: 3_500,
        currency: 'USD',
        date: '2026-11-02',
        dueDate: '2026-12-02',
        status: 'sent',
        items: [{
          id: 'l-1',
          itemId: `${ws}_itemX`,
          description: 'Silk Scarf',
          quantity: 1,
          rateCents: 3_500,
          amountCents: 3_500,
          accountId: `${ws}_sales`,
          dimensions: { location: 'LOC-NO-COST' },
        }],
      },
    });
    assert.equal(noCostSale.ok, false);
    if (!noCostSale.ok) {
      assert.match(noCostSale.message, /Set the agreed cost on the consignor location first/i);
    }
    assert.equal(db.read(`chartAccounts/${CONSIGNMENT_ACCRUED_ACCOUNT_ID(ws)}`), undefined, 'no system account leaked on failed sale');

    // Purchase bill targeting LOC-NO-COST is refused
    const badBill = await run(billCreateCommand, {
      bill: {
        vendorId: `${ws}_v1`,
        number: 'BILL-INTO-CONSIGNOR',
        amountCents: 2_000,
        currency: 'USD',
        date: '2026-11-03',
        dueDate: '2026-12-03',
        status: 'unpaid',
        splits: [{
          id: 'sp-1',
          itemId: `${ws}_itemX`,
          quantity: 2,
          amountCents: 2_000,
          accountId: `${ws}_inv`,
          dimensions: { location: 'LOC-NO-COST' },
        }],
      },
    });
    assert.equal(badBill.ok, false);
    if (!badBill.ok) {
      assert.equal(badBill.status, 400);
      assert.match(badBill.message, /holds supplier-owned stock/i);
    }

    // stock.transfer into or out of LOC-NO-COST is refused
    const badTransfer = await run(inventoryTransferCommand, {
      itemId: `${ws}_itemX`,
      from: 'LOC-NO-COST',
      to: 'MAIN',
      quantity: 1,
      date: '2026-11-04',
    });
    assert.equal(badTransfer.ok, false);
    if (!badTransfer.ok) {
      assert.equal(badTransfer.status, 400);
      assert.match(badTransfer.message, /holds supplier-owned stock/i);
    }

    // Archiving LOC-NO-COST while 5 consigned units remain is refused 409
    const badArchive = await run(dimensionNodeCommand, {
      dimensionId: 'location',
      nodeId: 'LOC-NO-COST',
      fields: { status: 'archived' },
    });
    assert.equal(badArchive.ok, false);
    if (!badArchive.ok) assert.equal(badArchive.status, 409);
  });

  it('enforces authz on inventory.consignmentmove (unauthenticated 401, viewer 403, cross-workspace 403, bookkeeper 200) and reverses consigned stock on invoice void', async () => {
    const ws = 'ws-bf05-authz';
    const harness = await commandHarness({
      commands: [dimensionNodeCommand, inventoryConsignmentMoveCommand, invoiceCreateCommand, invoiceUpdateCommand],
      workspaceId: ws,
      seed(db) {
        seedBooks(db, ws, 'USD');
        db.seed(`workspaces/${ws}`, {
          uid: owner.uid,
          members: [owner.uid, 'book-1', 'view-1'],
          roles: { [owner.uid]: 'owner', 'book-1': 'bookkeeper', 'view-1': 'viewer' },
          currency: 'USD',
          defaultCurrency: 'USD',
        });
      },
    });
    try {
      const markRes = await harness.run(owner.uid, 'workspace.dimensionnode', {
        node: {
          id: 'LOC-AUTH',
          dimensionId: 'location',
          description: 'Consignor Shelf',
          status: 'active',
          consignment: { kind: 'from-supplier', vendorId: `${ws}_v1`, unitCost: { cents: 1_500, currency: 'USD' } },
        },
      });
      assert.equal(markRes.status, 200);

      const moveInput = { direction: 'receive', itemId: `${ws}_itemX`, locationId: 'LOC-AUTH', quantity: 8, date: '2026-11-01' };

      // unauthenticated -> 401
      const unauthRes = await harness.run('', 'inventory.consignmentmove', moveInput);
      assert.equal(unauthRes.status, 401);

      // viewer (insufficient_role) -> 403
      const viewerRes = await harness.run('view-1', 'inventory.consignmentmove', moveInput);
      assert.equal(viewerRes.status, 403);

      // cross_workspace outsider -> 403
      const outsiderRes = await harness.run('outsider-99', 'inventory.consignmentmove', moveInput);
      assert.equal(outsiderRes.status, 403);

      // authorized bookkeeper -> 200
      const bookRes = await harness.run('book-1', 'inventory.consignmentmove', moveInput);
      assert.equal(bookRes.status, 200);

      // Invoice sale of 3 units -> holdings = 5; voiding the unsettled invoice restores holdings = 8 and clears accrued liability
      const saleRes = await harness.run('book-1', 'invoice.create', {
        invoice: {
          id: `${ws}_inv_void`,
          customerId: `${ws}_c1`,
          number: 'INV-VOID-1',
          amountCents: 9_000,
          currency: 'USD',
          date: '2026-11-02',
          dueDate: '2026-12-02',
          status: 'sent',
          items: [{
            id: 'l-1',
            itemId: `${ws}_itemX`,
            description: 'Silk Scarf',
            quantity: 3,
            rateCents: 3_000,
            amountCents: 9_000,
            accountId: `${ws}_sales`,
            dimensions: { location: 'LOC-AUTH' },
          }],
        },
      });
      assert.equal(saleRes.status, 200);

      const voidRes = await harness.run('book-1', 'invoice.update', {
        id: `${ws}_inv_void`,
        data: { status: 'void' },
      });
      assert.equal(voidRes.status, 200);

      const moves = await allCollection<StockMove>(harness.db, 'stockMoves', ws);
      const nodes = await allCollection<DimensionNode>(harness.db, 'dimensionNodes', ws);
      const items = await allCollection<InventoryItem>(harness.db, 'inventory', ws);
      const rows = consignorLocationRows({
        items,
        moves,
        nodes,
        vendors: [{ id: `${ws}_v1`, name: 'Milan Consignor SRL' }],
        baseCurrency: 'USD',
      });
      assert.equal(rows.length, 1);
      assert.equal(rows[0].quantity, 8); // 8 received - 3 sold + 3 reversed = 8
      const txs = await allCollection<Transaction>(harness.db, 'transactions', ws);
      assert.equal(accountBalance(txs, CONSIGNMENT_ACCRUED_ACCOUNT_ID(ws), 'USD'), 0);
    } finally {
      await harness.close();
    }
  });
});

describe('BF-05 phase 4: InventoryItemDialog legacy selector retirement and ConsignmentStockPanel migration prompt', () => {
  afterEach(() => cleanup());

  it('hides the legacy item-level Consignment selector for new/unmarked items while letting legacy-marked items clear it, and surfaces migration prompt', () => {
    setComponentWorkspace('owner');
    const unmarked: InventoryItem = {
      id: 'i-plain',
      uid: 'u1',
      workspaceId: 'component-workspace',
      name: 'Plain Chair',
      sku: 'CH-1',
      quantityAtHand: 4,
      unitCostCents: 1_000,
      unitPriceCents: 2_000,
      reorderPoint: 0,
      createdAt: '2026-11-01',
    };
    const legacyMarked: InventoryItem = {
      ...unmarked,
      id: 'i-legacy',
      name: 'Legacy Consigned Rug',
      consignment: 'from-supplier',
    };

    const view = render(
      <InventoryItemDialog
        open
        editingItem={unmarked}
        categories={[]}
        canChangeStock
        onClose={() => {}}
        onSubmit={() => {}}
        onAdjust={() => {}}
      />,
    );
    assert.equal(document.getElementById('inv-consignment'), null, 'retired for unmarked items');

    view.rerender(
      <InventoryItemDialog
        open
        editingItem={legacyMarked}
        categories={[]}
        canChangeStock
        onClose={() => {}}
        onSubmit={() => {}}
        onAdjust={() => {}}
      />,
    );
    assert.ok(document.getElementById('inv-consignment'), 'legacy-marked item can still clear its legacy mark');
    cleanup();

    render(
      <ConsignmentStockPanel
        items={[legacyMarked]}
        currency="USD"
        locationNodes={[{ id: 'LOC-1', dimensionId: 'location', description: 'Supplier Rack' }]}
        customers={[]}
        vendors={[{ id: 'v-1', name: 'Milan Consignor SRL' }]}
        canEditLocations
      />,
    );
    assert.match(screen.getByRole('note').textContent || '', /Legacy item-level consignment/i);
  });
});


it('settlement cannot clear a sale accrual before the sale date (JPY and KWD)', () => {
  for (const [currency, accruedBaseCents] of [['JPY', 13200], ['KWD', 132000]] as const) {
    const sale = {
      id: `sale-${currency}`, date: '2026-11-20', status: 'posted', currency,
      totalAmountCents: accruedBaseCents,
      metadata: { type: 'consignment-cogs-auto', consignmentLocationId: 'rack', vendorId: 'supplier',
        accruedBaseCents, units: 6 },
    } as unknown as Transaction;
    const input = { vendorId: 'supplier', transactions: [sale], bills: [],
      settlement: { locationId: 'rack', vendorId: 'supplier', saleTxIds: [sale.id], units: 6, accruedBaseCents } };
    assert.equal(validateConsignmentSettlement({ ...input, postingDate: '2026-11-19' })?.status, 409);
    assert.equal(validateConsignmentSettlement({ ...input, postingDate: '2026-11-20' }), null);
    assert.equal(validateConsignmentSettlement({ ...input, postingDate: '2026-11-21' }), null);
  }
});

it('preserves historical consignment cohorts, full coordinates and immutable supplier lifecycle (JPY/KWD)', async () => {
  for (const [currency, scale] of [['JPY', 1], ['KWD', 10]] as const) {
    const ws = `bf-review-${currency}`;
    const db = new MemoryDb();
    seedBooks(db, ws, currency);
    const run = (definition: Parameters<typeof runRegisteredCommand>[1]['definition'], input: unknown) =>
      runRegisteredCommand(fakeRequest(owner, input), { definition, workspaceId: ws, input }, runnerDependencies(db));
    const node = { id: `${ws}-rack`, dimensionId: 'location', description: 'Supplier A rack', status: 'active',
      consignment: { kind: 'from-supplier', vendorId: `${ws}_v1`, unitCost: { cents: 2200 * scale, currency } } };
    assert.equal((await run(dimensionNodeCommand, { node })).ok, true);
    const move = { itemId: `${ws}_itemX`, locationId: node.id, date: '2026-11-01' };
    assert.equal((await run(inventoryConsignmentMoveCommand, { ...move, direction: 'receive', quantity: 20 })).ok, true);
    // Valid labels, including required/self-balancing entity coordinates, travel to both sides.
    for (const [dimensionId, id] of [['project', 'p1'], ['project', 'p2'], ['property', 'prop'], ['entity', 'ent']]) {
      db.seed(`dimensionNodes/${ws}-${id}`, { id: `${ws}-${id}`, workspaceId: ws, dimensionId, description: id, status: 'active' });
    }
    const items = [2, 4].map((quantity, i) => ({ id: `l${i}`, itemId: `${ws}_itemX`, description: 'Scarf', quantity,
      rateCents: 3500 * scale, amountCents: quantity * 3500 * scale, accountId: `${ws}_sales`,
      dimensions: { location: node.id, project: `${ws}-p${i + 1}`, property: `${ws}-prop`, entity: `${ws}-ent` } }));
    const invId = `${ws}-invoice`;
    assert.equal((await run(invoiceCreateCommand, { invoice: { id: invId, number: 'INV-cohorts', customerId: `${ws}_c1`, amountCents: 21000 * scale,
      date: '2026-11-02', status: 'sent', currency, items } })).ok, true);
    const liveAccrual = () => {
      const txs = db.entries('transactions').map(d => ({ ...d.data, id: d.id }) as unknown as Transaction);
      const reversed = new Set(txs.filter(t => t.metadata?.isReversal).map(t => t.metadata?.reversesTxId));
      return txs.find(t => t.metadata?.type === 'consignment-cogs-auto' && !t.metadata?.isReversal && !reversed.has(t.id))!;
    };
    assert.equal(liveAccrual().totalAmountCents, 13200 * scale);
    assert.equal((await run(dimensionNodeCommand, { node: { ...node, consignment: { ...node.consignment, unitCost: { cents: 3000 * scale, currency } } } })).ok, true);
    assert.equal((await run(invoiceUpdateCommand, { id: invId, data: { customerName: 'Unrelated edit' } })).ok, true);
    assert.equal(liveAccrual().totalAmountCents, 13200 * scale, '6 old units are still 132, not 180');
    const bigger = items.map((l, i) => i ? l : { ...l, quantity: 3, amountCents: 10500 * scale });
    assert.equal((await run(invoiceUpdateCommand, { id: invId, data: { items: bigger, amountCents: 24500 * scale } })).ok, true);
    assert.equal(liveAccrual().totalAmountCents, 16200 * scale, 'one extra unit at 30, six retained at 22');
    assert.equal((await run(invoiceUpdateCommand, { id: invId, data: { customerName: 'Second unchanged edit' } })).ok, true);
    const acc = liveAccrual();
    assert.equal(acc.totalAmountCents, 16200 * scale, 'cohorts survive repeated reposts');
    const cost = acc.lines.filter(l => l.accountId === `${ws}_cogs`);
    assert.deepEqual(cost.map(l => l.amountCents), [7400 * scale, 8800 * scale]);
    for (const line of acc.lines) assert.ok(line.dimensions?.project && line.dimensions?.property && line.dimensions?.entity && line.dimensions?.location);
    // All remaining A stock is returned before the sale is reversed: holdings are zero,
    // but the outstanding historical sale still forbids assigning this rack to B.
    assert.equal((await run(inventoryConsignmentMoveCommand, { ...move, date: '2026-12-31', direction: 'return', quantity: 13 })).ok, true);
    db.seed(`vendors/${ws}-B`, { id: `${ws}-B`, workspaceId: ws, name: 'Supplier B' });
    assert.equal((await run(dimensionNodeCommand, { node: { ...node, consignment: { ...node.consignment, vendorId: `${ws}-B` } } })).ok, false);
    // Settle +700 variance: 7,400:8,800 shares use exact integer allocation, retain coordinates on AP too.
    const unsettled = unsettledConsignmentSales({ transactions: db.entries('transactions').map(d => ({ ...d.data, id: d.id }) as unknown as Transaction), bills: [] });
    const bill = buildConsignmentSettlementDraftBill({ workspaceId: ws, location: node as DimensionNode, unsettledSales: unsettled,
      date: '2026-12-31', dueDate: '2026-11-30', baseCurrency: currency });
    const issued = await run(billCreateCommand, { bill: { ...bill, id: `${ws}-settle`, status: 'approved', amountCents: 16900 * scale } });
    assert.equal(issued.ok, true, JSON.stringify(issued));
    const settled = db.entries('transactions').map(d => d.data as unknown as Transaction).find(t => t.metadata?.billId === `${ws}-settle`)!;
    assert.equal(settled.lines.reduce((sum, l) => sum + l.amountCents, 0), 0);
    assert.ok(settled.lines.every(l => l.dimensions?.project && l.dimensions?.property && l.dimensions?.entity));
    // Release settlement before voiding, then A's restored stock cannot become B's stock.
    assert.equal((await run(billUpdateCommand, { id: `${ws}-settle`, data: { status: 'void' } })).ok, true);
    assert.equal((await run(invoiceUpdateCommand, { id: invId, data: { status: 'void' } })).ok, true);
    assert.equal((await run(inventoryConsignmentMoveCommand, { ...move, date: '2026-12-31', direction: 'return', quantity: 7 })).ok, true);
    db.seed(`vendors/${ws}-B`, { id: `${ws}-B`, workspaceId: ws, name: 'Supplier B' });
    const reassigned = await run(dimensionNodeCommand, { node: { ...node, consignment: { ...node.consignment, vendorId: `${ws}-B` } } });
    assert.equal(reassigned.ok, false, 'even zero holdings retain historical A ownership');
  }
});

it('settlement allocations reconcile at every complete coordinate including odd minor units and source splits', async () => {
  const { allocateConsignmentSettlementLines, consignmentSettlementCoordinates } = await import('../lib/consignmentSettlement');
  const { lineLabelShares } = await import('../lib/labelShares');
  for (const currency of ['JPY', 'KWD']) {
    const source = { id: 'sale', uid: 'owner', workspaceId: 'ws', date: '2026-11-01', description: 'Consignment accrual', totalAmountCents: 3, status: 'completed', type: 'actual', currency, lines: [{ id: 'supplier-share', accountId: 'accrued', amountCents: -3,
      dimensions: { location: 'rack', property: 'prop' }, splitAllocations: [
        { weight: 1 / 3, dimensions: { project: 'p1', entity: 'A' } }, { weight: 2 / 3, dimensions: { project: 'p2', entity: 'B' } },
      ] }] } as Transaction;
    const coordinates = consignmentSettlementCoordinates([source], ['sale'], 'accrued');
    for (const variance of [-1, 1]) {
      const lines = allocateConsignmentSettlementLines([
        { accountId: 'accrued', amountCents: 3 }, { accountId: 'cogs', amountCents: variance }, { accountId: 'ap', amountCents: -(3 + variance) },
      ], coordinates);
      for (const accountId of ['accrued', 'cogs', 'ap']) {
        assert.equal(lines.filter(l => l.accountId === accountId).reduce((n, l) => n + l.amountCents, 0), accountId === 'accrued' ? 3 : accountId === 'cogs' ? variance : -(3 + variance));
      }
      for (const project of ['p1', 'p2']) {
        assert.equal(lines.filter(l => l.dimensions?.project === project).reduce((n, l) => n + l.amountCents, 0), 0, 'every entity × project × property × location balances');
      }
      assert.ok(lines.every(l => l.metadata.sourceTransactionId === 'sale' && l.metadata.sourceLineId === 'supplier-share'));
      const shares = lines.flatMap(line => lineLabelShares(line, undefined, 'project', 'USD'));
      assert.equal(shares.reduce((n, s) => n + s.line.amountCents, 0), 0);
    }
  }
});

it('unchanged FX/unit basis survives cost and currency changes, reductions and repeated quantity increases', async () => {
  const { planInvoiceConsignmentAccruals, consignorItemHoldings } = await import('../lib/consignmentSettlement');
  const node = { id: 'rack', dimensionId: 'location', description: 'Rack', consignment: { kind: 'from-supplier', vendorId: 'A', unitCost: { cents: 2200, currency: 'EUR' } } } as DimensionNode;
  const invoice = { number: 'INV-FX', currency: 'EUR', exchangeRate: 1.1,
    items: [{ id: 'l1', itemId: 'item', description: 'item', accountId: 'sales', quantity: 6, rateCents: 5000, amountCents: 30000, dimensions: { location: 'rack' } }] };
  const input = { invoiceId: 'invoice', invoice, date: '2026-11-01', uid: 'owner', workspaceId: 'ws', baseCurrency: 'USD',
    cogsAccount: { id: 'cogs', name: 'COGS' }, accruedAccount: { id: 'accrued', name: 'Accrued' }, items: [{ id: 'item' }], nodes: [node] };
  const first = planInvoiceConsignmentAccruals(input)[0];
  assert.equal(first.accruedBaseCents, 14520); // EUR 132.00 × 1.10 = USD 145.20
  const originals = [{ ...first.tx, id: 'sale-1' } as Transaction];
  const changed = { ...input, invoice: { ...invoice, exchangeRate: 1.25 }, nodes: [{ ...node, consignment: { kind: 'from-supplier' as const, vendorId: 'A', unitCost: { cents: 3000, currency: 'EUR' } } }] };
  assert.equal(planInvoiceConsignmentAccruals({ ...changed, originalAccruals: originals })[0].accruedBaseCents, 14520);
  const extra = planInvoiceConsignmentAccruals({ ...changed, originalAccruals: originals, invoice: { ...changed.invoice, items: [{ ...invoice.items[0], quantity: 7 }] } })[0];
  assert.equal(extra.accruedBaseCents, 18270); // six old units + one EUR 30 × 1.25
  const nextOriginal = [{ ...extra.tx, id: 'sale-2' } as Transaction];
  assert.equal(planInvoiceConsignmentAccruals({ ...changed, originalAccruals: nextOriginal, invoice: { ...changed.invoice, items: [{ ...invoice.items[0], quantity: 5 }] } })[0].accruedBaseCents, 12100);
  const otherCurrency = { ...changed, nodes: [{ ...node, consignment: { kind: 'from-supplier' as const, vendorId: 'A', unitCost: { cents: 3000, currency: 'JPY' } } }] };
  const unchanged = planInvoiceConsignmentAccruals({ ...otherCurrency, originalAccruals: originals })[0];
  assert.equal(unchanged.accruedBaseCents, 14520);
  assert.equal(unchanged.termsCurrency, 'EUR', 'old units keep original terms even when current terms change currency');
  assert.throws(() => planInvoiceConsignmentAccruals({ ...otherCurrency, originalAccruals: originals, invoice: { ...invoice,
    metadata: { consignmentExchangeRate: 0.0067 }, items: [...invoice.items, { ...invoice.items[0], id: 'new-line', quantity: 1 }] } }), /different terms currencies/);
  assert.equal(first.tx.date, '2026-11-01');
  assert.equal(first.tx.totalAmountCents, 14520, 'old-period entry is never rewritten');
  const moves = [{ itemId: 'item', locationId: 'rack', ownedBy: { vendorId: 'A' }, quantity: 6, date: '2026-11-01' },
    { itemId: 'item', locationId: 'rack', ownedBy: { vendorId: 'B' }, quantity: 3, date: '2026-11-02' }] as StockMove[];
  assert.equal(consignorItemHoldings('rack', 'item', moves, [node], 'A'), 6);
  assert.equal(consignorItemHoldings('rack', 'item', moves, [node], 'B'), 3, 'another owner cannot consume A’s restored units');
});
