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
import { inventoryConsignmentMoveCommand, inventoryTransferCommand } from '../server/commands/inventoryFlow';
import { inventoryAsOf } from '../lib/inventoryAsOf';
import { valuationByLocation } from '../lib/stockValuation';
import { checkStockAgainstBooks } from '../lib/stockInvariants';
import { itemDetails, type StockMove } from '../lib/stockMoves';
import { lineAmount, isPostable } from '../lib/txFilters';
import {
  CONSIGNMENT_ACCRUED_ACCOUNT_ID,
  buildConsignmentSettlementDraftBill,
  consignorLocationRows,
  unsettledConsignmentSales,
  validateConsignmentSettlement,
} from '../lib/consignmentStock';
import InventoryItemDialog from '../components/inventory/InventoryItemDialog';
import ConsignmentStockPanel from '../components/inventory/ConsignmentStockPanel';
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
    assert.equal(approveA.ok, true);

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
      assert.equal(settled.ok, true);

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
