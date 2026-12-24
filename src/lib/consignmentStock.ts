/**
 * A-34 (tracker BF-05): consignment stock — stock held **from** a third party (the supplier still
 * owns it) and stock of ours held **at** a third party (a customer, a showroom, a repair shop).
 *
 * What this is: a mark on the item (`InventoryItem.consignment`) and a report of those items with
 * their quantity and value at the item's own cost, so a person can see what is not ours / not here.
 * What it is not: a posting. Consignment stock on the books is a judgement (the value here is the
 * item's cost, not a claim about ownership), so nothing is written to the ledger by this module.
 * Pure.
 */

export type ConsignmentKind = 'from-supplier' | 'at-customer';

import { unitCostMicroCentsOf, valueOfUnits } from './averageCost';
import { minorToMajor } from './currencyMinorUnits';
import { stockByLocation, type StockMove } from './stockMoves';
import type { DimensionNode } from '../types';
import { shellWords } from '../locales/areas/shell-words';

export interface ConsignmentItem {
  id: string;
  name: string;
  sku?: string;
  quantityAtHand: number;
  unitCostCents: number;
  unitCostMicroCents?: number;
  unitPriceCents?: number;
  measurementUnit?: string;
  consignment?: string;
}

export interface ConsignmentRow {
  id: string;
  name: string;
  sku: string;
  direction: ConsignmentKind;
  /** 'in': the supplier's stock sits here; 'out': ours sits somewhere else */
  directionLabel: string;
  quantity: number;
  unitCostCents: number;
  valueCents: number;
  measurementUnit?: string;
}

export const CONSIGNMENT_OPTIONS: Array<{ value: string; label: string; description: string }> = [
  { value: '', get label() { return shellWords.t('consignmentStock.notConsignment'); }, get description() { return shellWords.t('consignmentStock.ordinaryStockBusiness'); } },
  { value: 'from-supplier', get label() { return shellWords.t('consignmentStock.heldFromSupplier'); }, get description() { return shellWords.t('consignmentStock.supplierStillOwnsSitsHere'); } },
  { value: 'at-customer', get label() { return shellWords.t('consignmentStock.oursHeldElsewhere'); }, get description() { return shellWords.t('consignmentStock.ourStockCustomerShowroomRepair'); } },
];

/** The direction of an item's mark, or undefined when it is ordinary stock. */
export function consignmentKind(item: { consignment?: string } | null | undefined): ConsignmentKind | undefined {
  return item?.consignment === 'from-supplier' || item?.consignment === 'at-customer' ? item.consignment : undefined;
}

export function isConsignment(item: { consignment?: string } | null | undefined): boolean {
  return consignmentKind(item) !== undefined;
}

/** The label a screen shows for a direction. */
export function consignmentLabel(kind: ConsignmentKind | undefined): string {
  return CONSIGNMENT_OPTIONS.find(o => o.value === kind)?.label || '';
}

/** Value at the item's own cost: quantity × unit cost, whole cents (the parts' rule: no made-up value). */
export function consignmentValueCents(item: ConsignmentItem): number {
  return valueOfUnits(item.quantityAtHand, unitCostMicroCentsOf(item));
}

/** The consignment rows of a list, in the report's order (direction, then name). */
export function consignmentRows(items: ConsignmentItem[]): ConsignmentRow[] {
  return items.flatMap(item => {
    const direction = consignmentKind(item);
    if (!direction) return [];
    return [{
      id: item.id, name: item.name, sku: item.sku || '', direction,
      directionLabel: direction === 'from-supplier' ? 'In (supplier’s)' : 'Out (ours, elsewhere)',
      quantity: item.quantityAtHand, unitCostCents: item.unitCostCents, valueCents: consignmentValueCents(item),
      ...(item.measurementUnit ? { measurementUnit: item.measurementUnit } : {}),
    }];
  }).sort((a, b) => a.direction === b.direction ? a.name.localeCompare(b.name) : (a.direction === 'from-supplier' ? -1 : 1));
}

export interface ConsignmentSummary {
  items: number;
  /** what is here but the supplier's */
  heldFromSupplierCents: number;
  heldCount: number;
  /** what is ours but elsewhere */
  atCustomerCents: number;
  atCount: number;
  /** total value at cost, by direction */
  totalCents: number;
}

export function consignmentSummary(items: ConsignmentItem[]): ConsignmentSummary {
  const rows = consignmentRows(items);
  const sum = (direction: ConsignmentKind) => rows.filter(r => r.direction === direction);
  const held = sum('from-supplier');
  const out = sum('at-customer');
  const total = held.reduce((s, r) => s + r.valueCents, 0) + out.reduce((s, r) => s + r.valueCents, 0);
  return {
    items: rows.length,
    heldFromSupplierCents: held.reduce((s, r) => s + r.valueCents, 0),
    heldCount: held.length,
    atCustomerCents: out.reduce((s, r) => s + r.valueCents, 0),
    atCount: out.length,
    totalCents: total,
  };
}

/** The report as CSV rows: the same columns the screen shows. `currency` is the workspace currency
 * the costs are written in, so the amounts use its own minor units. */
export function consignmentCsvRows(items: ConsignmentItem[], currency?: string): Array<Array<string | number>> {
  return consignmentRows(items).map(r => [
    r.name, r.sku, r.directionLabel, r.quantity, r.measurementUnit || '', minorToMajor(r.unitCostCents, currency), minorToMajor(r.valueCents, currency),
  ]);
}

export const CONSIGNMENT_CSV_HEADERS = /* @__PURE__ */ (() => ['Item', 'SKU', 'Direction', 'Quantity', 'Unit', 'Unit cost', 'Value'])();

/* -------------------------------------------------------------------------- */
/* BF-05 phase 1: Consignee locations (ours held at a customer)               */
/* -------------------------------------------------------------------------- */

export interface ConsigneeLocationRow {
  rowKey: string;
  locationId: string;
  locationName: string;
  customerId: string;
  customerName: string;
  itemId: string;
  itemName: string;
  sku: string;
  quantity: number;
  unitCostCents: number;
  valueCents: number;
  measurementUnit?: string;
}

export interface ConsigneeInvoiceMismatch {
  locationId: string;
  locationName: string;
  consigneeCustomerId: string;
  consigneeCustomerName: string;
  invoiceCustomerId?: string;
  invoiceCustomerName?: string;
}

export function isConsigneeLocationNode(node: DimensionNode | null | undefined): node is DimensionNode & {
  consignment: { kind: 'at-customer'; customerId: string };
} {
  return Boolean(
    node &&
    node.dimensionId === 'location' &&
    node.consignment?.kind === 'at-customer' &&
    typeof node.consignment.customerId === 'string' &&
    node.consignment.customerId.trim().length > 0,
  );
}

/** Match a location reference on a move or invoice line (by node id, description, or alias) to a Location DimensionNode. */
export function resolveLocationNode(rawLocation: string | undefined, nodes: DimensionNode[]): DimensionNode | undefined {
  const needle = (rawLocation || '').trim();
  if (!needle) return undefined;
  const lower = needle.toLocaleLowerCase();
  for (const node of nodes) {
    if (node.dimensionId !== 'location') continue;
    if (node.id === needle || node.id.toLocaleLowerCase() === lower) return node;
    if ((node.description || '').trim().toLocaleLowerCase() === lower) return node;
    if ((node.aliases || []).some(a => a.trim().toLocaleLowerCase() === lower)) return node;
  }
  return undefined;
}

/**
 * BF-05 phase 1: Units and cost at each consignee location from stockMoves (`stockByLocation`).
 * No posting changes — revenue and COGS post only when an invoice for sold units posts.
 */
export function consigneeLocationRows(input: {
  items: ConsignmentItem[];
  moves: StockMove[];
  nodes: DimensionNode[];
  customers?: Array<{ id: string; name?: string }>;
}): ConsigneeLocationRow[] {
  const consigneeNodes = new Map<string, DimensionNode & { consignment: { kind: 'at-customer'; customerId: string } }>();
  for (const node of input.nodes) {
    if (isConsigneeLocationNode(node)) consigneeNodes.set(node.id, node);
  }
  if (consigneeNodes.size === 0) return [];

  const customerNameById = new Map<string, string>();
  for (const c of input.customers || []) {
    if (c.id) customerNameById.set(c.id, (c.name || c.id).trim());
  }

  const movesByItem = new Map<string, StockMove[]>();
  for (const m of input.moves) {
    if (!m.itemId) continue;
    let bucket = movesByItem.get(m.itemId);
    if (!bucket) {
      bucket = [];
      movesByItem.set(m.itemId, bucket);
    }
    bucket.push(m);
  }

  const rows: ConsigneeLocationRow[] = [];
  for (const item of input.items) {
    const itemMoves = movesByItem.get(item.id) || [];
    if (itemMoves.length === 0) continue;
    const byLoc = stockByLocation(itemMoves);
    const qtyByNodeId = new Map<string, number>();
    for (const [rawLoc, qty] of byLoc.entries()) {
      if (!rawLoc || qty === 0) continue;
      const locNode = consigneeNodes.get(rawLoc) || (() => {
        const resolved = resolveLocationNode(rawLoc, input.nodes);
        return resolved && isConsigneeLocationNode(resolved) ? resolved : undefined;
      })();
      if (!locNode) continue;
      qtyByNodeId.set(locNode.id, Math.round(((qtyByNodeId.get(locNode.id) || 0) + qty) * 1e6) / 1e6);
    }
    for (const [nodeId, qty] of qtyByNodeId.entries()) {
      if (!(qty > 0)) continue;
      const locNode = consigneeNodes.get(nodeId)!;
      const customerId = locNode.consignment.customerId;
      const valueCents = Math.round(qty * item.unitCostCents);
      rows.push({
        rowKey: `${locNode.id}::${item.id}`,
        locationId: locNode.id,
        locationName: (locNode.description || locNode.id).trim(),
        customerId,
        customerName: customerNameById.get(customerId) || customerId,
        itemId: item.id,
        itemName: item.name,
        sku: item.sku || '',
        quantity: qty,
        unitCostCents: item.unitCostCents,
        valueCents,
        ...(item.measurementUnit ? { measurementUnit: item.measurementUnit } : {}),
      });
    }
  }

  return rows.sort((a, b) =>
    a.locationName.localeCompare(b.locationName) || a.itemName.localeCompare(b.itemName),
  );
}

/** BF-05 phase 1 guard: a consignee location cannot be archived/unassigned while it holds units (by id, description, or alias). */
export function consigneeLocationHoldings(locationId: string, moves: StockMove[], nodes?: DimensionNode[]): number {
  const targetId = locationId.trim();
  if (!targetId) return 0;
  const movesByItem = new Map<string, StockMove[]>();
  for (const m of moves) {
    const key = m.itemId || '__item__';
    let bucket = movesByItem.get(key);
    if (!bucket) {
      bucket = [];
      movesByItem.set(key, bucket);
    }
    bucket.push(m);
  }
  let totalHeld = 0;
  for (const itemMoves of movesByItem.values()) {
    const byLoc = stockByLocation(itemMoves);
    let itemHeld = 0;
    for (const [rawLoc, qty] of byLoc.entries()) {
      if (!rawLoc || qty === 0) continue;
      const matches = rawLoc === targetId || (nodes ? resolveLocationNode(rawLoc, nodes)?.id === targetId : false);
      if (matches) itemHeld = Math.round((itemHeld + qty) * 1e6) / 1e6;
    }
    if (itemHeld > 0) totalHeld = Math.round((totalHeld + itemHeld) * 1e6) / 1e6;
  }
  return totalHeld;
}

/**
 * BF-05 phase 1 warning (not a block): warn when an invoice line draws from a consignee location
 * whose assigned customer differs from the invoice's customer.
 */
export function invoiceConsigneeCustomerWarnings(input: {
  customerId?: string;
  lines: Array<{ quantity?: number; dimensions?: Record<string, string> }>;
  nodes: DimensionNode[];
  customers?: Array<{ id: string; name?: string }>;
}): ConsigneeInvoiceMismatch[] {
  const customerNameById = new Map<string, string>();
  for (const c of input.customers || []) {
    if (c.id) customerNameById.set(c.id, (c.name || c.id).trim());
  }
  const seenLocations = new Set<string>();
  const warnings: ConsigneeInvoiceMismatch[] = [];
  const invoiceCustomerId = (input.customerId || '').trim();

  for (const line of input.lines) {
    if ((Number(line.quantity) || 0) <= 0) continue;
    const rawLoc = line.dimensions?.location;
    if (!rawLoc) continue;
    const node = resolveLocationNode(rawLoc, input.nodes);
    if (!node || !isConsigneeLocationNode(node)) continue;
    const consigneeCustomerId = node.consignment.customerId;
    if (invoiceCustomerId && invoiceCustomerId === consigneeCustomerId) continue;
    if (!invoiceCustomerId) continue;
    if (seenLocations.has(node.id)) continue;
    seenLocations.add(node.id);
    warnings.push({
      locationId: node.id,
      locationName: (node.description || node.id).trim(),
      consigneeCustomerId,
      consigneeCustomerName: customerNameById.get(consigneeCustomerId) || consigneeCustomerId,
      invoiceCustomerId,
      invoiceCustomerName: customerNameById.get(invoiceCustomerId) || invoiceCustomerId,
    });
  }
  return warnings;
}

export const CONSIGNEE_LOCATION_CSV_HEADERS = [
  'Location',
  'Consignee customer',
  'Item',
  'SKU',
  'Quantity',
  'Unit',
  'Unit cost',
  'Value at cost',
];

export function consigneeLocationCsvRows(
  rows: ConsigneeLocationRow[],
  currency?: string,
): Array<Array<string | number>> {
  return rows.map(r => [
    r.locationName,
    r.customerName,
    r.itemName,
    r.sku,
    r.quantity,
    r.measurementUnit || '',
    minorToMajor(r.unitCostCents, currency),
    minorToMajor(r.valueCents, currency),
  ]);
}

export {
  CONSIGNMENT_ACCRUED_ACCOUNT_ID,
  CONSIGNMENT_COGS_TYPE,
  CONSIGNOR_LOCATION_CSV_HEADERS,
  buildConsignmentSettlementDraftBill,
  claimedConsignmentSaleTxIds,
  consignorItemHoldings,
  consignorLocationCsvRows,
  consignorLocationHoldings,
  consignorLocationRows,
  ensureConsignmentAccruedAccount,
  consignmentSettlementCoordinates,
  allocateConsignmentSettlementLines,
  isConsignorInvoiceLine,
  isConsignorLocationNode,
  planInvoiceConsignmentAccruals,
  unsettledConsignmentSales,
  validateConsignmentSettlement,
  type ConsignedSaleMoveSpec,
  type ConsignmentSettlementMeta,
  type ConsignorLocationRow,
  type PlannedConsignmentLocationAccrual,
  type UnsettledConsignmentSale,
} from './consignmentSettlement';

