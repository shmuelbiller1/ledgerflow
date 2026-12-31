/**
 * BF-05 phase 1: Consignee locations (ours at a customer).
 *
 * Hand-worked figures (per `docs/design/BF-05-consignment-stock.md` + multi-currency rule):
 *  1. USD (2 decimals, exact BF-05 spec):
 *     - Purchase 100 chairs @ $12.00 (1_200c) into Main
 *     - Transfer 20 from Main to consignee location LOC-LYON ("Showroom — Atelier Lyon"): 0 postings
 *     - Invoice 5 chairs from LOC-LYON: COGS = 5 × 1_200c = 6_000c ($60.00) posted ONLY by the invoice
 *     - Return 3 unsold from LOC-LYON to Main: 0 postings
 *     - Consignee report: 20 - 5 - 3 = 12 units @ 1_200c = 14_400c ($144.00) at Atelier Lyon; Main = 83 units.
 *  2. JPY (0 decimals):
 *     - Purchase 50 lamps @ ¥4,500 (4_500 yen) into Main -> send 15 to LOC-GINZA -> sell 4 (COGS = ¥18,000) -> return 2
 *     - Consignee report: 15 - 4 - 2 = 9 units @ 4_500 = 40_500 yen (¥40,500).
 *  3. KWD (3 decimals):
 *     - Purchase 30 rugs @ KWD 18.500 (18_500 fils) into Main -> send 10 to LOC-SALMIYA -> sell 3 (COGS = 55_500 fils = KWD 55.500) -> return 1
 *     - Consignee report: 10 - 3 - 1 = 6 units @ 18_500 = 111_000 fils (KWD 111.000).
 */
import './helpers/dom';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import {
  consigneeLocationCsvRows,
  consigneeLocationHoldings,
  consigneeLocationRows,
  invoiceConsigneeCustomerWarnings,
} from '../lib/consignmentStock';
import { stockByLocation, type StockMove } from '../lib/stockMoves';
import { planInvoiceCogs } from '../services/invoiceCogs';
import { dimensionNodeCommand } from '../server/commands/dimensions';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import ConsignmentStockPanel from '../areas/stock/ui/ConsignmentStockPanel';
import { ConsigneeInvoiceWarning } from '../components/sales/ConsigneeInvoiceWarning';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';
import { makeInvoice } from './fixtures';
import type { DimensionNode } from '../types';

const mkMove = (over: Partial<StockMove>): StockMove => ({
  workspaceId: 'ws-bf05',
  itemId: 'chair-1',
  date: '2026-11-01',
  kind: 'adjustment',
  quantity: 0,
  quantityBefore: 0,
  quantityAfter: 0,
  unitCostCents: 1_200,
  valueCents: 0,
  seq: '1',
  uid: 'u1',
  createdAt: '2026-11-01T00:00:00Z',
  ...over,
});

afterEach(() => {
  cleanup();
  useUIStore.setState({ language: 'en' });
});

describe('BF-05 phase 1: Worked consignee location figures (USD, JPY, KWD) & COGS only on invoice', () => {
  it('USD worked figure: 100 @ $12.00 -> send 20 -> sell 5 -> return 3 -> 12 units ($144.00) at customer; COGS $60.00 only from invoice', () => {
    const nodes: DimensionNode[] = [
      { id: 'MAIN', dimensionId: 'location', description: 'Main Warehouse', status: 'active' },
      {
        id: 'LOC-LYON',
        dimensionId: 'location',
        description: 'Showroom — Atelier Lyon',
        status: 'active',
        consignment: { kind: 'at-customer', customerId: 'cust-lyon' },
      },
    ];
    const customers = [
      { id: 'cust-lyon', name: 'Atelier Lyon' },
      { id: 'cust-other', name: 'Direct Walk-in Buyer' },
    ];
    const moves: StockMove[] = [
      mkMove({ seq: '1', kind: 'purchase', quantity: 100, quantityBefore: 0, quantityAfter: 100, unitCostCents: 1_200, locationId: 'MAIN' }),
      mkMove({ seq: '2', kind: 'transfer-out', quantity: -20, quantityBefore: 100, quantityAfter: 80, unitCostCents: 1_200, locationId: 'MAIN' }),
      mkMove({ seq: '3', kind: 'transfer-in', quantity: 20, quantityBefore: 80, quantityAfter: 100, unitCostCents: 1_200, locationId: 'LOC-LYON' }),
      mkMove({ seq: '4', kind: 'sale', quantity: -5, quantityBefore: 100, quantityAfter: 95, unitCostCents: 1_200, locationId: 'LOC-LYON' }),
      mkMove({ seq: '5', kind: 'transfer-out', quantity: -3, quantityBefore: 95, quantityAfter: 92, unitCostCents: 1_200, locationId: 'LOC-LYON' }),
      mkMove({ seq: '6', kind: 'transfer-in', quantity: 3, quantityBefore: 92, quantityAfter: 95, unitCostCents: 1_200, locationId: 'MAIN' }),
    ];

    const byLoc = stockByLocation(moves);
    assert.equal(byLoc.get('MAIN'), 83);
    assert.equal(byLoc.get('LOC-LYON'), 12);

    const rows = consigneeLocationRows({
      items: [{ id: 'chair-1', name: 'Oak Chair', sku: 'CH-OAK', quantityAtHand: 95, unitCostCents: 1_200 }],
      moves,
      nodes,
      customers,
    });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].locationId, 'LOC-LYON');
    assert.equal(rows[0].customerName, 'Atelier Lyon');
    assert.equal(rows[0].quantity, 12);
    assert.equal(rows[0].unitCostCents, 1_200);
    assert.equal(rows[0].valueCents, 14_400); // $144.00

    // Invoice COGS posts ONLY for the 5 sold units = 6_000 cents ($60.00)
    const saleInv = makeInvoice({
      id: 'inv-lyon-1',
      customerId: 'cust-lyon',
      items: [{
        id: 'line-1',
        itemId: 'chair-1',
        description: 'Oak Chair',
        quantity: 5,
        rateCents: 2_500,
        amountCents: 12_500,
        accountId: 'acc-sales',
        unitCostCents: 1_200,
        dimensions: { location: 'LOC-LYON' },
      }],
    });
    const cogsPlan = planInvoiceCogs({
      invoiceId: saleInv.id,
      invoice: saleInv,
      date: '2026-11-10',
      uid: 'u1',
      workspaceId: 'ws-bf05',
      baseCurrency: 'USD',
      inventoryAccount: { id: 'acc-inv', name: 'Inventory' },
      cogsAccount: { id: 'acc-cogs', name: 'COGS' },
      items: [{ id: 'chair-1', name: 'Oak Chair', unitCostCents: 1_200 }],
    });
    assert.equal(cogsPlan.entries.length, 1);
    assert.equal(cogsPlan.entries[0].totalAmountCents, 6_000); // $60.00

    // No warning when invoicing Atelier Lyon; non-blocking warning when invoicing Direct Walk-in Buyer
    assert.equal(
      invoiceConsigneeCustomerWarnings({ customerId: 'cust-lyon', lines: saleInv.items || [], nodes, customers }).length,
      0,
    );
    const mismatch = invoiceConsigneeCustomerWarnings({
      customerId: 'cust-other',
      lines: saleInv.items || [],
      nodes,
      customers,
    });
    assert.equal(mismatch.length, 1);
    assert.equal(mismatch[0].consigneeCustomerName, 'Atelier Lyon');
    assert.equal(mismatch[0].invoiceCustomerName, 'Direct Walk-in Buyer');
  });

  it('JPY (0 dec: 9 × ¥4,500 = ¥40,500) and KWD (3 dec: 6 × 18.500 = 111.000) worked consignee figures & CSV', () => {
    const jpyNodes: DimensionNode[] = [{
      id: 'LOC-GINZA',
      dimensionId: 'location',
      description: 'Ginza Gallery',
      consignment: { kind: 'at-customer', customerId: 'c-ginza' },
    }];
    const jpyMoves: StockMove[] = [
      mkMove({ itemId: 'lamp-1', seq: '1', kind: 'purchase', quantity: 50, unitCostCents: 4_500, locationId: 'MAIN' }),
      mkMove({ itemId: 'lamp-1', seq: '2', kind: 'transfer-out', quantity: -15, unitCostCents: 4_500, locationId: 'MAIN' }),
      mkMove({ itemId: 'lamp-1', seq: '3', kind: 'transfer-in', quantity: 15, unitCostCents: 4_500, locationId: 'LOC-GINZA' }),
      mkMove({ itemId: 'lamp-1', seq: '4', kind: 'sale', quantity: -4, unitCostCents: 4_500, locationId: 'LOC-GINZA' }),
      mkMove({ itemId: 'lamp-1', seq: '5', kind: 'transfer-out', quantity: -2, unitCostCents: 4_500, locationId: 'LOC-GINZA' }),
      mkMove({ itemId: 'lamp-1', seq: '6', kind: 'transfer-in', quantity: 2, unitCostCents: 4_500, locationId: 'MAIN' }),
    ];
    const jpyRows = consigneeLocationRows({
      items: [{ id: 'lamp-1', name: 'Brass Lamp', sku: 'LP-1', quantityAtHand: 46, unitCostCents: 4_500 }],
      moves: jpyMoves,
      nodes: jpyNodes,
      customers: [{ id: 'c-ginza', name: 'Ginza Gallery KK' }],
    });
    assert.equal(jpyRows[0].quantity, 9);
    assert.equal(jpyRows[0].valueCents, 40_500); // ¥40,500 (integer yen)
    assert.deepEqual(consigneeLocationCsvRows(jpyRows, 'JPY')[0].slice(-2), [4_500, 40_500]);

    const kwdNodes: DimensionNode[] = [{
      id: 'LOC-SALMIYA',
      dimensionId: 'location',
      description: 'Salmiya Showroom',
      consignment: { kind: 'at-customer', customerId: 'c-salmiya' },
    }];
    const kwdMoves: StockMove[] = [
      mkMove({ itemId: 'rug-1', seq: '1', kind: 'purchase', quantity: 30, unitCostCents: 18_500, locationId: 'MAIN' }),
      mkMove({ itemId: 'rug-1', seq: '2', kind: 'transfer-out', quantity: -10, unitCostCents: 18_500, locationId: 'MAIN' }),
      mkMove({ itemId: 'rug-1', seq: '3', kind: 'transfer-in', quantity: 10, unitCostCents: 18_500, locationId: 'LOC-SALMIYA' }),
      mkMove({ itemId: 'rug-1', seq: '4', kind: 'sale', quantity: -3, unitCostCents: 18_500, locationId: 'LOC-SALMIYA' }),
      mkMove({ itemId: 'rug-1', seq: '5', kind: 'transfer-out', quantity: -1, unitCostCents: 18_500, locationId: 'LOC-SALMIYA' }),
      mkMove({ itemId: 'rug-1', seq: '6', kind: 'transfer-in', quantity: 1, unitCostCents: 18_500, locationId: 'MAIN' }),
    ];
    const kwdRows = consigneeLocationRows({
      items: [{ id: 'rug-1', name: 'Silk Rug', sku: 'RG-1', quantityAtHand: 27, unitCostCents: 18_500 }],
      moves: kwdMoves,
      nodes: kwdNodes,
      customers: [{ id: 'c-salmiya', name: 'Salmiya Interiors' }],
    });
    assert.equal(kwdRows[0].quantity, 6);
    assert.equal(kwdRows[0].valueCents, 111_000); // KWD 111.000
    assert.deepEqual(consigneeLocationCsvRows(kwdRows, 'KWD')[0].slice(-2), [18.5, 111]);
  });
});

describe('BF-05 phase 1: workspace.dimensionnode consignee guards & UI warning/report', () => {
  it('saves consignee mark on Location values, refuses non-location axes or missing customers, and blocks archiving while holding units', async () => {
    const db = new MemoryDb();
    seedWorkspace(db);
    db.seed(`customers/cust-1`, { id: 'cust-1', workspaceId, name: 'Atelier Lyon' });

    const run = (input: unknown) =>
      runRegisteredCommand(
        fakeRequest(owner, input),
        { definition: dimensionNodeCommand, workspaceId, input },
        runnerDependencies(db),
      );

    // Non-location axis refused
    const badAxis = await run({
      node: { id: 'P1', dimensionId: 'property', description: 'Tower', consignment: { kind: 'at-customer', customerId: 'cust-1' } },
    });
    assert.equal(badAxis.ok, false);
    if (!badAxis.ok) assert.equal(badAxis.status, 400);

    // Unknown customer refused
    const badCustomer = await run({
      node: { id: 'LOC-LYON', dimensionId: 'location', description: 'Atelier Lyon', consignment: { kind: 'at-customer', customerId: 'no-such' } },
    });
    assert.equal(badCustomer.ok, false);
    if (!badCustomer.ok) assert.equal(badCustomer.status, 404);

    // Valid consignee location created
    const created = await run({
      node: { id: 'LOC-LYON', dimensionId: 'location', description: 'Atelier Lyon', status: 'active', consignment: { kind: 'at-customer', customerId: 'cust-1' } },
    });
    assert.equal(created.ok, true);

    // Seed 12 units at LOC-LYON -> archiving or unmarking is refused (409 CONFLICT)
    db.seed('stockMoves/m1', { workspaceId, itemId: 'chair-1', locationId: 'LOC-LYON', quantity: 12 });
    assert.equal(consigneeLocationHoldings('LOC-LYON', [{ workspaceId, itemId: 'chair-1', locationId: 'LOC-LYON', quantity: 12 } as StockMove]), 12);

    const archiveBlocked = await run({
      dimensionId: 'location',
      nodeId: 'LOC-LYON',
      fields: { status: 'archived' },
    });
    assert.equal(archiveBlocked.ok, false);
    if (!archiveBlocked.ok) {
      assert.equal(archiveBlocked.status, 409);
      assert.match(archiveBlocked.message, /remaining 12 unit/i);
    }

    const unmarkBlocked = await run({
      dimensionId: 'location',
      nodeId: 'LOC-LYON',
      fields: { consignment: null },
    });
    assert.equal(unmarkBlocked.ok, false);
    if (!unmarkBlocked.ok) assert.equal(unmarkBlocked.status, 409);

    // Bulk replacement (`workspace.dimensionnodes`) and migration (`workspace.dimensionnodesmigrate`)
    // both enforce consignee held-unit guards and preserve consignee marks when `consignment` is supplied.
    const { dimensionNodesCommand, dimensionNodesMigrateCommand } = await import('../server/commands/dimensions');
    const runBulk = (nodes: unknown[]) =>
      runRegisteredCommand(
        fakeRequest(owner, { nodes }),
        { definition: dimensionNodesCommand, workspaceId, input: { nodes } },
        runnerDependencies(db),
      );
    const runMigrate = (nodes: unknown[]) =>
      runRegisteredCommand(
        fakeRequest(owner, { nodes }),
        { definition: dimensionNodesMigrateCommand, workspaceId, input: { nodes } },
        runnerDependencies(db),
      );

    const bulkDropBlocked = await runBulk([
      { id: 'LOC-LYON', dimensionId: 'location', description: 'Atelier Lyon', status: 'active' },
    ]);
    assert.equal(bulkDropBlocked.ok, false);
    if (!bulkDropBlocked.ok) assert.equal(bulkDropBlocked.status, 409);

    const migrateDropBlocked = await runMigrate([
      { id: 'LOC-LYON', dimensionId: 'location', description: 'Atelier Lyon', status: 'active' },
    ]);
    assert.equal(migrateDropBlocked.ok, false);
    if (!migrateDropBlocked.ok) assert.equal(migrateDropBlocked.status, 409);

    // Negative balance on an unrelated item (-12 lamps) cannot cancel +12 chairs at LOC-LYON
    db.seed('stockMoves/m-neg-lamp', { workspaceId, itemId: 'lamp-1', locationId: 'LOC-LYON', quantity: -12, seq: '1b' });
    const negOtherItemBlocked = await run({
      dimensionId: 'location',
      nodeId: 'LOC-LYON',
      fields: { consignment: null },
    });
    assert.equal(negOtherItemBlocked.ok, false);
    if (!negOtherItemBlocked.ok) assert.equal(negOtherItemBlocked.status, 409);

    const bulkKeepOk = await runBulk([
      {
        id: 'LOC-LYON',
        dimensionId: 'location',
        description: 'Atelier Lyon Renamed',
        status: 'active',
        consignment: { kind: 'at-customer', customerId: 'cust-1' },
      },
    ]);
    assert.equal(bulkKeepOk.ok, true);
    assert.deepEqual(
      (db.read(`dimensionNodes/${workspaceId}_location_LOC-LYON`) as { consignment?: unknown } | undefined)?.consignment,
      { kind: 'at-customer', customerId: 'cust-1' },
    );

    // Return the remaining 12 units -> archiving would succeed once alias stock is zero too
    db.seed('stockMoves/m2', { workspaceId, itemId: 'chair-1', locationId: 'LOC-LYON', quantity: -12, seq: '2' });

    // Stock moved under the location's description ('Atelier Lyon Renamed') also blocks clearing consignee mark!
    db.seed('stockMoves/m3', { workspaceId, itemId: 'chair-1', locationId: 'Atelier Lyon Renamed', quantity: 5, seq: '3' });
    const aliasHeldConflict = await run({
      dimensionId: 'location',
      nodeId: 'LOC-LYON',
      fields: { consignment: null },
    });
    assert.equal(aliasHeldConflict.ok, false);
    if (!aliasHeldConflict.ok) assert.equal(aliasHeldConflict.status, 409);

    // Move those 5 units out via canonical ID -> clearing consignment to `null`, whole-node save with `consignment: null`, and archiving all succeed
    db.seed('stockMoves/m4', { workspaceId, itemId: 'chair-1', locationId: 'LOC-LYON', quantity: -5, seq: '4' });
    const clearOk = await run({
      dimensionId: 'location',
      nodeId: 'LOC-LYON',
      fields: { consignment: null },
    });
    assert.equal(clearOk.ok, true);
    const bulkWithClearedNull = await runBulk([
      { id: 'LOC-LYON', dimensionId: 'location', description: 'Atelier Lyon Renamed', status: 'active', consignment: null },
    ]);
    assert.equal(bulkWithClearedNull.ok, true);

    const archiveOk = await run({
      dimensionId: 'location',
      nodeId: 'LOC-LYON',
      fields: { status: 'archived' },
    });
    assert.equal(archiveOk.ok, true);
  });

  it('combines positive alias moves and negative node-ID moves before filtering positive consignee rows', () => {
    const nodes: DimensionNode[] = [{
      id: 'LOC-LYON',
      dimensionId: 'location',
      description: 'Atelier Lyon',
      status: 'active',
      consignment: { kind: 'at-customer', customerId: 'cust-lyon' },
    }];
    const rows = consigneeLocationRows({
      items: [{ id: 'chair-1', name: 'Oak Chair', sku: 'CH-1', quantityAtHand: 15, unitCostCents: 1_000 }],
      nodes,
      customers: [{ id: 'cust-lyon', name: 'Atelier Lyon' }],
      moves: [
        mkMove({ seq: '1', kind: 'transfer-in', quantity: 20, unitCostCents: 1_000, locationId: 'Atelier Lyon' }),
        mkMove({ seq: '2', kind: 'sale', quantity: -5, unitCostCents: 1_000, locationId: 'LOC-LYON' }),
      ],
    });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].rowKey, 'LOC-LYON::chair-1');
    assert.equal(rows[0].quantity, 15);
    assert.equal(rows[0].valueCents, 15_000);
  });

  it('renders ConsignmentStockPanel consignee table and ConsigneeInvoiceWarning banner', () => {
    setComponentWorkspace('owner');
    const nodes: DimensionNode[] = [{
      id: 'LOC-LYON',
      dimensionId: 'location',
      description: 'Showroom — Atelier Lyon',
      status: 'active',
      consignment: { kind: 'at-customer', customerId: 'cust-lyon' },
    }];
    const customers = [
      { id: 'cust-lyon', name: 'Atelier Lyon' },
      { id: 'cust-buyer', name: 'Walk-in Buyer' },
    ];
    useLedgerStore.setState({ dimensionNodes: nodes });

    render(
      <>
        <ConsignmentStockPanel
          items={[{ id: 'chair-1', name: 'Oak Chair', sku: 'CH-1', quantityAtHand: 95, unitCostCents: 1_200 }]}
          currency="USD"
          nodes={nodes}
          customers={customers}
          moves={[mkMove({ seq: '1', kind: 'transfer-in', quantity: 12, unitCostCents: 1_200, locationId: 'LOC-LYON' })]}
        />
        <ConsigneeInvoiceWarning
          customerId="cust-buyer"
          lines={[{ quantity: 2, dimensions: { location: 'LOC-LYON' } }]}
          customers={customers}
        />
      </>,
    );

    assert.ok(screen.getAllByText('Showroom — Atelier Lyon').length >= 1);
    assert.ok(screen.getAllByText('Atelier Lyon').length >= 1);
    assert.ok(screen.getAllByText('$144.00').length >= 1);
    assert.ok(screen.getByText(/You can still save if the consignee sold to their own buyer/i));
  });

  it('loads stock moves once per open, and words arriving does not load them again', async () => {
    setComponentWorkspace('owner');
    const nodes: DimensionNode[] = [{
      id: 'LOC-LYON',
      dimensionId: 'location',
      description: 'Showroom — Atelier Lyon',
      status: 'active',
      consignment: { kind: 'at-customer', customerId: 'cust-lyon' },
    }];
    const customers = [{ id: 'cust-lyon', name: 'Atelier Lyon' }];
    const urls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      const body = url.includes('/rest/v1/') ? [] : { status: 'ok' };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    const stockReads = () => urls.filter(url => url.includes('/rest/v1/stockMoves')).length;
    render(
      <ConsignmentStockPanel
        items={[{ id: 'chair-1', name: 'Oak Chair', sku: 'CH-1', quantityAtHand: 95, unitCostCents: 1_200 }]}
        currency="USD"
        nodes={nodes}
        customers={customers}
        transactions={[]}
        bills={[]}
        vendors={[]}
      />,
    );
    await waitFor(() => assert.ok(stockReads() >= 1, 'the panel asks for stock moves on open'));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)); });
    const before = stockReads();
    await act(async () => { useUIStore.setState({ language: 'he' }); });
    assert.ok(await screen.findByRole('heading', { name: 'מלאי בקונסיגנציה' }), 'the Hebrew words arrived');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); });
    assert.equal(stockReads(), before, 'words arriving did not load the stock moves again');
  });
});
