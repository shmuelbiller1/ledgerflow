/**
 * BF-05 phases 2 & 3: supplier-owned consignment locations (`from-supplier`),
 * sale COGS accrual (`Dr Cost of Goods Sold / Cr Consignment payable (accrued)`),
 * and vendor settlement draft + double-settlement validation. Pure.
 */
import { allocateCents } from './Allocation';
import { lineAllocationParts } from './labelShares';
import { isIsoDate } from './warehouseRecordUtils';
import { convertMinorUnits, minorToMajor } from './currencyMinorUnits';
import { singles } from './units';
import { isPostable } from './txFilters';
import { isSupplierOwnedMove, orderedMoves, type StockMove } from './stockMoves';
import { resolveLocationNode, type ConsignmentItem } from './consignmentStock';
import type { Bill, ChartAccount, ConsignorLocationMark, DimensionNode, Invoice, Transaction } from '../types';
import { shellWords } from '../locales/areas/shell-words';
import { stockShared } from '../locales/areas/stock-shared';

export const CONSIGNMENT_COGS_TYPE = 'consignment-cogs-auto';

export const CONSIGNMENT_ACCRUED_ACCOUNT_ID = (workspaceId: string): string =>
  `${workspaceId}_consignment_payable_accrued`;

export interface ConsignorLocationRow {
  rowKey: string;
  locationId: string;
  locationName: string;
  vendorId: string;
  vendorName: string;
  itemId: string;
  itemName: string;
  sku: string;
  quantity: number;
  unitCostCents: number;
  costCurrency: string;
  unitCostMissing: boolean;
  valueCents: number;
  measurementUnit?: string;
}

export interface ConsignmentSettlementMeta {
  locationId: string;
  vendorId: string;
  saleTxIds: string[];
  units: number;
  accruedBaseCents: number;
  termsCurrency?: string;
  termsAmountCents?: number;
}

export interface UnsettledConsignmentSale {
  txId: string;
  invoiceId: string;
  date: string;
  locationId: string;
  vendorId: string;
  units: number;
  accruedBaseCents: number;
  termsCurrency: string;
  termsAmountCents: number;
}

export interface ConsignedSaleMoveSpec {
  itemId: string;
  itemName: string;
  locationId: string;
  vendorId: string;
  customerId?: string;
  lineId?: string;
  labels?: Record<string, string>;
  units: number;
  accruedBaseCents: number;
  termsAmountCents?: number;
  cohorts?: Array<{ units: number; termsAmountCents: number; accruedBaseCents: number }>;
}

export interface PlannedConsignmentLocationAccrual {
  locationId: string;
  locationName: string;
  vendorId: string;
  units: number;
  accruedBaseCents: number;
  termsCurrency: string;
  termsAmountCents: number;
  moves: ConsignedSaleMoveSpec[];
  tx: {
    id?: string;
    uid: string;
    workspaceId: string;
    date: string;
    description: string;
    totalAmountCents: number;
    currency: string;
    exchangeRate: number;
    status: 'completed';
    type: 'actual';
    createdAt: string;
    metadata: Record<string, unknown>;
    lines: Array<{
      id: string;
      accountId: string;
      accountName: string;
      amountCents: number;
      baseAmountCents: number;
      description: string;
      dimensions?: Record<string, string>;
      metadata?: Record<string, unknown>;
    }>;
  };
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

export function isConsignorLocationNode(node: DimensionNode | null | undefined): node is DimensionNode & {
  consignment: ConsignorLocationMark;
} {
  return Boolean(
    node &&
    node.dimensionId === 'location' &&
    node.consignment?.kind === 'from-supplier' &&
    typeof node.consignment.vendorId === 'string' &&
    node.consignment.vendorId.trim().length > 0,
  );
}

/** Supplier-owned units of `itemId` currently held at consignor `locationId` (matched by id, description, or alias). */
export function consignorItemHoldings(
  locationId: string,
  itemId: string,
  moves: StockMove[],
  nodes?: DimensionNode[],
  vendorId?: string,
): number {
  const targetLoc = locationId.trim();
  if (!targetLoc || !itemId) return 0;
  let qty = 0;
  for (const m of orderedMoves(moves)) {
    if (!isSupplierOwnedMove(m) || m.itemId !== itemId || (vendorId && m.ownedBy?.vendorId !== vendorId)) continue;
    const rawLoc = (m.locationId || '').trim();
    if (!rawLoc) continue;
    const matches = rawLoc === targetLoc || (nodes ? resolveLocationNode(rawLoc, nodes)?.id === targetLoc : false);
    if (matches) qty = round6(qty + (Number(m.quantity) || 0));
  }
  return qty;
}

/** Total positive supplier-owned units across all items at `locationId` (blocks archiving/unmarking while > 0). */
export function consignorLocationHoldings(
  locationId: string,
  moves: StockMove[],
  nodes?: DimensionNode[],
): number {
  const targetLoc = locationId.trim();
  if (!targetLoc) return 0;
  const itemIds = new Set<string>();
  for (const m of moves) {
    if (isSupplierOwnedMove(m) && m.itemId) itemIds.add(m.itemId);
  }
  let total = 0;
  for (const itemId of itemIds) {
    const held = consignorItemHoldings(targetLoc, itemId, moves, nodes);
    if (held > 0) total = round6(total + held);
  }
  return total;
}

export function consignorLocationRows(input: {
  items: ConsignmentItem[];
  moves: StockMove[];
  nodes: DimensionNode[];
  vendors?: Array<{ id: string; name?: string }>;
  baseCurrency: string;
}): ConsignorLocationRow[] {
  const baseCurrency = input.baseCurrency.trim().toUpperCase();
  const consignorNodes = input.nodes.filter(isConsignorLocationNode);
  if (consignorNodes.length === 0) return [];

  const vendorNameById = new Map<string, string>();
  for (const v of input.vendors || []) {
    if (v.id) vendorNameById.set(v.id, (v.name || v.id).trim());
  }
  const itemById = new Map(input.items.map(i => [i.id, i]));
  const itemIds = new Set<string>();
  for (const m of input.moves) {
    if (isSupplierOwnedMove(m) && m.itemId) itemIds.add(m.itemId);
  }

  const rows: ConsignorLocationRow[] = [];
  for (const locNode of consignorNodes) {
    const vendorId = locNode.consignment.vendorId;
    const unitCost = locNode.consignment.unitCost;
    const unitCostMissing = !unitCost || typeof unitCost.cents !== 'number';
    const unitCostCents = unitCostMissing ? 0 : Math.round(unitCost.cents);
    const costCurrency = (unitCost?.currency || baseCurrency).toUpperCase();

    for (const itemId of itemIds) {
      const qty = consignorItemHoldings(locNode.id, itemId, input.moves, input.nodes, vendorId);
      if (!(qty > 0)) continue;
      const item = itemById.get(itemId);
      rows.push({
        rowKey: `${locNode.id}::${itemId}`,
        locationId: locNode.id,
        locationName: (locNode.description || locNode.id).trim(),
        vendorId,
        vendorName: vendorNameById.get(vendorId) || vendorId,
        itemId,
        itemName: item?.name || itemId,
        sku: item?.sku || '',
        quantity: qty,
        unitCostCents,
        costCurrency,
        unitCostMissing,
        valueCents: unitCostMissing ? 0 : Math.round(qty * unitCostCents),
        ...(item?.measurementUnit ? { measurementUnit: item.measurementUnit } : {}),
      });
    }
  }
  return rows.sort((a, b) => a.locationName.localeCompare(b.locationName) || a.itemName.localeCompare(b.itemName));
}

export const CONSIGNOR_LOCATION_CSV_HEADERS = [
  'Location',
  'Supplier',
  'Item',
  'SKU',
  'Quantity',
  'Unit',
  'Agreed unit cost',
  'Currency',
  'Agreed value',
];

export function consignorLocationCsvRows(rows: ConsignorLocationRow[]): Array<Array<string | number>> {
  return rows.map(r => [
    r.locationName,
    r.vendorName,
    r.itemName,
    r.sku,
    r.quantity,
    r.measurementUnit || '',
    r.unitCostMissing ? '' : minorToMajor(r.unitCostCents, r.costCurrency),
    r.costCurrency,
    r.unitCostMissing ? '' : minorToMajor(r.valueCents, r.costCurrency),
  ]);
}

/** Synthesize or return `${workspaceId}_consignment_payable_accrued` without writing to DB until commit. */
export function ensureConsignmentAccruedAccount(
  accounts: ChartAccount[],
  workspaceId: string,
  uid: string,
): { account: ChartAccount; created: boolean } {
  const id = CONSIGNMENT_ACCRUED_ACCOUNT_ID(workspaceId);
  const existing = accounts.find(a => a.id === id);
  if (existing) return { account: existing, created: false };
  const usedCodes = new Set(accounts.map(a => String(a.code || '').trim()).filter(Boolean));
  let code = '2160';
  for (let candidate = 2160; candidate <= 2169; candidate++) {
    if (!usedCodes.has(String(candidate))) {
      code = String(candidate);
      break;
    }
  }
  if (usedCodes.has(code)) code = '2160-CS';
  return {
    created: true,
    account: {
      id,
      workspaceId,
      uid,
      name: 'Consignment payable (accrued)',
      type: 'liability',
      category: 'Current Liabilities',
      code,
      balanceCents: 0,
      isSystem: true,
    },
  };
}

function invoiceLinesOf(inv: Partial<Invoice>): NonNullable<Invoice['items']> {
  return inv.items || [];
}

/** True when an invoice line draws from a supplier-owned consignor location (`from-supplier`). */
export function isConsignorInvoiceLine(
  line: { dimensions?: Record<string, string> },
  nodes: DimensionNode[] | undefined,
): boolean {
  if (!nodes?.length || !line.dimensions?.location) return false;
  const loc = resolveLocationNode(line.dimensions.location, nodes);
  return isConsignorLocationNode(loc);
}

/**
 * BF-05 phase 2: Plan the `Dr Cost of Goods Sold / Cr Consignment payable (accrued)` entries and
 * supplier-owned sale moves for all lines on an issued invoice that draw from `'from-supplier'` locations.
 */
export function planInvoiceConsignmentAccruals(input: {
  invoiceId: string;
  invoice: Partial<Invoice>;
  date: string;
  uid: string;
  workspaceId: string;
  baseCurrency: string;
  cogsAccount: { id: string; name: string } | null;
  accruedAccount: { id: string; name: string };
  items: Array<{ id: string; name?: string; itemType?: string; unitsPerPackage?: number }>;
  nodes: DimensionNode[];
  originalAccruals?: Transaction[];
}): PlannedConsignmentLocationAccrual[] {
  const lines = invoiceLinesOf(input.invoice);
  if (!lines.length || !input.nodes.length) return [];

  const baseCurrency = input.baseCurrency.trim().toUpperCase();
  const invCurrency = (input.invoice.currency || baseCurrency).toUpperCase();
  const invNum = input.invoice.number || input.invoiceId;
  const itemById = new Map(input.items.map(i => [i.id, i]));

  const byLoc = new Map<string, {
    node: DimensionNode & { consignment: ConsignorLocationMark };
    termsCurrency: string;
    termsAmountCents: number;
    accruedBaseCents: number;
    units: number;
    moves: ConsignedSaleMoveSpec[];
  }>();

  for (const [position, line] of lines.entries()) {
    const rawLoc = line.dimensions?.location;
    if (!rawLoc) continue;
    const locNode = resolveLocationNode(rawLoc, input.nodes);
    if (!isConsignorLocationNode(locNode)) continue;
    const qty = Number(line.quantity) || 0;
    if (!(qty > 0)) continue;

    const locName = (locNode.description || locNode.id).trim();
    const unitCost = locNode.consignment.unitCost;
    if (!line.itemId) {
      throw new Error(stockShared.t('consignmentSettlement.chooseInventoryItemInvoiceWhen', { invNum, locName }));
    }
    const item = itemById.get(line.itemId);
    if (!item) {
      throw new Error(stockShared.t('consignmentSettlement.itemInvoiceWasNotFound', { itemId: line.itemId, invNum }));
    }
    if (item.itemType === 'service') {
      throw new Error(stockShared.t('consignmentSettlement.serviceItemCannotBeSold', { name: item.name || item.id, locName }));
    }
    if (!input.cogsAccount) {
      throw new Error(stockShared.t('consignmentSettlement.addCostGoodsSoldAccount'));
    }

    const stockUnits = round6(singles(qty, item.unitsPerPackage));
    const lineId = line.id || `position-${position}`;
    // Accruals posted before stored line ids existed name the line by its position
    // (`position-<index>`, or `__no_id_<index>` from the cost planner). A stored id generated
    // from that prior position aliases back to those keys, so the prior accrual is still found
    // after the line gains an id or is reordered; the new accrual records the current id.
    const legacyLineIds = (() => {
      const keys = [lineId];
      if (!line.id) keys.push(`__no_id_${position}`);
      else {
        const generated = /__line_(\d+)(?:_x*)?$/.exec(line.id);
        if (generated) keys.push(`position-${generated[1]}`, `__no_id_${generated[1]}`);
      }
      return [...new Set(keys)];
    })();
    const previous = (input.originalAccruals || []).find(tx => tx.metadata?.consignmentLocationId === locNode.id &&
      Array.isArray(tx.metadata?.items) && tx.metadata.items.some((m: { lineId?: string; itemId?: string }) => legacyLineIds.includes(String(m.lineId)) && m.itemId === item.id));
    const prior = (previous?.metadata?.items as ConsignedSaleMoveSpec[] | undefined)?.find(m => legacyLineIds.includes(String(m.lineId)) && m.itemId === item.id);
    const needsNewTerms = !prior || stockUnits > prior.units;
    if (needsNewTerms && (!unitCost || !Number.isFinite(unitCost.cents) || unitCost.cents < 0)) {
      throw new Error(stockShared.t('consignmentSettlement.setAgreedCostConsignorLocation', { locName }));
    }
    let termsCurrency = (unitCost?.currency || baseCurrency).toUpperCase();
    let lineTermsCents = Math.round(stockUnits * (unitCost?.cents || 0));

    let lineBaseCents: number;
    if (!needsNewTerms || termsCurrency === baseCurrency) {
      lineBaseCents = lineTermsCents;
    } else if (invCurrency === termsCurrency) {
      const rate = Number(input.invoice.exchangeRate);
      if (!(rate > 0 && Number.isFinite(rate))) {
        throw new Error(stockShared.t('consignmentSettlement.setPositiveExchangeRateInvoice', { invNum, termsCurrency, baseCurrency }));
      }
      lineBaseCents = convertMinorUnits(lineTermsCents, rate, termsCurrency, baseCurrency);
    } else {
      const customRate = Number((input.invoice.metadata as Record<string, unknown> | undefined)?.consignmentExchangeRate);
      if (!(customRate > 0 && Number.isFinite(customRate))) {
        throw new Error(
          stockShared.t('consignmentSettlement.consignorLocationCostWhileInvoice', { locName, termsCurrency, invNum, invCurrency }),
        );
      }
      lineBaseCents = convertMinorUnits(lineTermsCents, customRate, termsCurrency, baseCurrency);
    }

    const cohorts: NonNullable<ConsignedSaleMoveSpec['cohorts']> = [];
    if (previous && prior) {
      if (previous.metadata?.vendorId !== locNode.consignment.vendorId) throw new Error(stockShared.t('consignmentSettlement.originalConsignedSaleSupplierCannot'));
      const originalCurrency = String(previous.metadata?.termsCurrency || termsCurrency);
      if (stockUnits > prior.units && originalCurrency !== termsCurrency) throw new Error(stockShared.t('consignmentSettlement.issueSeparateSaleAdditionalUnits'));
      const oldCohorts = prior.cohorts || [{ units: prior.units, accruedBaseCents: prior.accruedBaseCents,
        termsAmountCents: prior.termsAmountCents ?? Math.round(Number(previous.metadata?.termsAmountCents) * prior.units / Number(previous.metadata?.units)) }];
      let left = stockUnits;
      for (const c of oldCohorts) {
        const take = Math.min(left, c.units);
        if (take > 0) cohorts.push({ units: take, termsAmountCents: Math.round(c.termsAmountCents * take / c.units), accruedBaseCents: Math.round(c.accruedBaseCents * take / c.units) });
        left = round6(left - take);
      }
      if (left > 0) cohorts.push({ units: left, termsAmountCents: Math.round(lineTermsCents * left / stockUnits), accruedBaseCents: Math.round(lineBaseCents * left / stockUnits) });
      termsCurrency = originalCurrency;
      lineTermsCents = cohorts.reduce((sum, c) => sum + c.termsAmountCents, 0);
      lineBaseCents = cohorts.reduce((sum, c) => sum + c.accruedBaseCents, 0);
    } else cohorts.push({ units: stockUnits, termsAmountCents: lineTermsCents, accruedBaseCents: lineBaseCents });

    const labels: Record<string, string> = {};
    for (const [k, v] of Object.entries(line.dimensions || {})) {
      if (k !== 'location' && typeof v === 'string' && v) labels[k] = v;
    }
    let bucket = byLoc.get(locNode.id);
    if (!bucket) {
      bucket = {
        node: locNode,
        termsCurrency,
        termsAmountCents: 0,
        accruedBaseCents: 0,
        units: 0,
        moves: [],
      };
      byLoc.set(locNode.id, bucket);
    }
    if (bucket.termsCurrency !== termsCurrency) throw new Error(stockShared.t('consignmentSettlement.useSeparateInvoicesConsignedUnits'));
    bucket.units = round6(bucket.units + stockUnits);
    bucket.termsAmountCents += lineTermsCents;
    bucket.accruedBaseCents += lineBaseCents;
    bucket.moves.push({
      itemId: item.id,
      itemName: String(item.name || item.id),
      locationId: locNode.id,
      vendorId: locNode.consignment.vendorId,
      ...(input.invoice.customerId ? { customerId: input.invoice.customerId } : {}),
      lineId,
      ...(Object.keys(labels).length ? { labels } : {}),
      units: stockUnits,
      accruedBaseCents: lineBaseCents,
      termsAmountCents: lineTermsCents,
      cohorts,
    });
  }

  const out: PlannedConsignmentLocationAccrual[] = [];
  for (const [, b] of byLoc) {
    const locName = (b.node.description || b.node.id).trim();
    const vendorId = b.node.consignment.vendorId;
    const cogsAcc = input.cogsAccount!;
    out.push({
      locationId: b.node.id,
      locationName: locName,
      vendorId,
      units: b.units,
      accruedBaseCents: b.accruedBaseCents,
      termsCurrency: b.termsCurrency,
      termsAmountCents: b.termsAmountCents,
      moves: b.moves,
      tx: {
        uid: input.uid,
        workspaceId: input.workspaceId,
        date: input.date,
        description: `Consigned COGS (accrued) — Invoice ${invNum} (${locName})`,
        totalAmountCents: b.accruedBaseCents,
        currency: baseCurrency,
        exchangeRate: 1,
        status: 'completed',
        type: 'actual',
        createdAt: new Date().toISOString(),
        metadata: {
          invoiceId: input.invoiceId,
          type: CONSIGNMENT_COGS_TYPE,
          consignmentLocationId: b.node.id,
          vendorId,
          units: b.units,
          accruedBaseCents: b.accruedBaseCents,
          termsCurrency: b.termsCurrency,
          termsAmountCents: b.termsAmountCents,
          items: b.moves.map(m => ({
            ...(m.lineId ? { lineId: m.lineId } : {}),
            ...m,
          })),
        },
        lines: b.moves.flatMap((move, index) => [
          { id: `cogs-${index}`, accountId: cogsAcc.id, accountName: cogsAcc.name, amountCents: move.accruedBaseCents,
            baseAmountCents: move.accruedBaseCents, description: `Consigned COGS — Invoice ${invNum}, line ${move.lineId}`,
            dimensions: { ...move.labels, location: b.node.id },
            metadata: { invoiceId: input.invoiceId, invoiceLineId: move.lineId, itemId: move.itemId, vendorId } },
          { id: `payable-${index}`, accountId: input.accruedAccount.id, accountName: input.accruedAccount.name, amountCents: -move.accruedBaseCents,
            baseAmountCents: -move.accruedBaseCents, description: `Consignment accrual — Invoice ${invNum}, line ${move.lineId}`,
            dimensions: { ...move.labels, location: b.node.id },
            metadata: { invoiceId: input.invoiceId, invoiceLineId: move.lineId, itemId: move.itemId, vendorId } },
        ]),
      },
    });
  }
  return out;
}

/** Source payable coordinates, not a client-supplied location summary, drive settlement allocation. */
export function consignmentSettlementCoordinates(transactions: Transaction[], saleTxIds: string[], accountId: string) {
  return transactions.filter(tx => saleTxIds.includes(tx.id)).flatMap(tx => tx.lines.filter(line => line.accountId === accountId && line.amountCents < 0)
    .flatMap(line => lineAllocationParts(line, [...new Set((line.splitAllocations || []).flatMap(a => Object.keys(a.dimensions)))])
      .map(part => ({ weight: Math.abs(part.amountCents), dimensions: part.dimensions, sourceTxId: tx.id, sourceLineId: line.id }))));
}

export function allocateConsignmentSettlementLines<T extends { amountCents: number; dimensions?: Record<string, string>; description?: string }>(lines: T[], coordinates: ReturnType<typeof consignmentSettlementCoordinates>) {
  if (!coordinates.length) throw new Error(stockShared.t('consignmentSettlement.consignmentSettlementSourceCoordinatesMissing'));
  const weights = coordinates.map(c => c.weight);
  const allocated = lines.map(line => allocateCents(Math.abs(line.amountCents), weights).map(n => Math.sign(line.amountCents) * n));
  // The AP control is last. Balance each complete coordinate, not just the unfiltered entry:
  // independently rounding a negative control can otherwise leave one cent between two entities.
  const control = allocated.length - 1;
  allocated[control] = coordinates.map((_, i) => -allocated.slice(0, control).reduce((sum, parts) => sum + parts[i], 0));
  return lines.flatMap((line, row) => coordinates.map((coordinate, i) => ({ ...line, amountCents: allocated[row][i],
    dimensions: coordinate.dimensions, metadata: { sourceTransactionId: coordinate.sourceTxId, sourceLineId: coordinate.sourceLineId || String(i) },
    description: `${line.description || ''} [${coordinate.sourceTxId}/${coordinate.sourceLineId || i}]` })));

}

const INACTIVE_BILL_STATUSES = new Set(['void', 'cancelled', 'rejected']);

export function claimedConsignmentSaleTxIds(
  bills: Array<Pick<Bill, 'id' | 'number' | 'status' | 'metadata'>>,
  excludeBillId?: string,
): Map<string, string> {
  const claimed = new Map<string, string>();
  for (const bill of bills) {
    if (excludeBillId && bill.id === excludeBillId) continue;
    if (INACTIVE_BILL_STATUSES.has(String(bill.status || ''))) continue;
    const settlement = bill.metadata?.consignmentSettlement as Partial<ConsignmentSettlementMeta> | undefined;
    if (!settlement || !Array.isArray(settlement.saleTxIds)) continue;
    for (const txId of settlement.saleTxIds) {
      if (typeof txId === 'string' && txId) claimed.set(txId, bill.number || bill.id);
    }
  }
  return claimed;
}

export function unsettledConsignmentSales(input: {
  transactions: Transaction[];
  bills: Array<Pick<Bill, 'id' | 'number' | 'status' | 'metadata'>>;
  locationId?: string;
  vendorId?: string;
  excludeBillId?: string;
  baseCurrency?: string;
}): UnsettledConsignmentSale[] {
  const reversed = new Set(
    input.transactions
      .filter(t => t.metadata?.isReversal && isPostable(t))
      .map(t => String(t.metadata?.reversesTxId || t.metadata?.reversedTransactionId || '')),
  );
  const claimed = claimedConsignmentSaleTxIds(input.bills, input.excludeBillId);
  const out: UnsettledConsignmentSale[] = [];

  for (const tx of input.transactions) {
    if (!isPostable(tx) || tx.metadata?.isReversal || reversed.has(tx.id)) continue;
    if (tx.metadata?.type !== CONSIGNMENT_COGS_TYPE) continue;
    if (claimed.has(tx.id)) continue;
    const locId = String(tx.metadata?.consignmentLocationId || '');
    const vendorId = String(tx.metadata?.vendorId || '');
    if (input.locationId && locId !== input.locationId) continue;
    if (input.vendorId && vendorId !== input.vendorId) continue;
    out.push({
      txId: tx.id,
      invoiceId: String(tx.metadata?.invoiceId || ''),
      date: String(tx.date || '').slice(0, 10),
      locationId: locId,
      vendorId,
      units: Number(tx.metadata?.units) || 0,
      accruedBaseCents: Math.round(Number(tx.metadata?.accruedBaseCents ?? tx.totalAmountCents) || 0),
      termsCurrency: String(tx.metadata?.termsCurrency || tx.currency || input.baseCurrency || '').toUpperCase(),
      termsAmountCents: Math.round(Number(tx.metadata?.termsAmountCents ?? tx.totalAmountCents) || 0),
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.txId.localeCompare(b.txId));
}

export function buildConsignmentSettlementDraftBill(input: {
  workspaceId: string;
  location: DimensionNode;
  unsettledSales: UnsettledConsignmentSale[];
  date: string;
  dueDate: string;
  baseCurrency: string;
  vendorName?: string;
  number?: string;
}): Omit<Bill, 'id' | 'uid'> {
  if (!isConsignorLocationNode(input.location)) {
    throw new Error(shellWords.t('consignmentSettlement.locationNotSupplierConsignmentLocation', { id: input.location.id }));
  }
  if (!input.unsettledSales.length) {
    throw new Error(shellWords.t('consignmentSettlement.noUnsettledConsignedSales', { description: input.location.description || input.location.id }));
  }
  const baseCurrency = input.baseCurrency.trim().toUpperCase();
  const vendorId = input.location.consignment.vendorId;
  const units = round6(input.unsettledSales.reduce((s, u) => s + u.units, 0));
  const accruedBaseCents = input.unsettledSales.reduce((s, u) => s + u.accruedBaseCents, 0);
  const termsSet = new Set(input.unsettledSales.map(u => u.termsCurrency));
  const singleTerms = termsSet.size === 1 ? [...termsSet][0] : baseCurrency;
  const termsAmountCents = termsSet.size === 1
    ? input.unsettledSales.reduce((s, u) => s + u.termsAmountCents, 0)
    : accruedBaseCents;
  const useTermsCurrency = singleTerms === baseCurrency;

  const settlement: ConsignmentSettlementMeta = {
    locationId: input.location.id,
    vendorId,
    saleTxIds: input.unsettledSales.map(u => u.txId),
    units,
    accruedBaseCents,
    termsCurrency: singleTerms,
    termsAmountCents,
  };

  return {
    workspaceId: input.workspaceId,
    vendorId,
    ...(input.vendorName ? { vendorName: input.vendorName } : {}),
    number: input.number || `CSET-${input.location.id}-${input.date.replace(/-/g, '')}`,
    amountCents: useTermsCurrency ? termsAmountCents : accruedBaseCents,
    currency: baseCurrency,
    date: input.date,
    issueDate: input.date,
    dueDate: input.dueDate,
    status: 'draft',
    metadata: {
      consignmentSettlement: settlement,
    },
  };
}

/**
 * Validate `bill.metadata.consignmentSettlement` against live ledger entries and existing bills.
 * Returns `{ status, message }` on refusal or `null` when valid.
 */
export function validateConsignmentSettlement(input: {
  postingDate: string;
  settlement: unknown;
  vendorId: string;
  transactions: Transaction[];
  bills: Array<Pick<Bill, 'id' | 'number' | 'status' | 'metadata'>>;
  currentBillId?: string;
}): { status: number; message: string } | null {
  if (!input.settlement || typeof input.settlement !== 'object' || Array.isArray(input.settlement)) {
    return { status: 400, message: stockShared.t('consignmentSettlement.invalidConsignmentsettlementMetadata') };
  }
  if (!isIsoDate(input.postingDate)) return { status: 400, message: stockShared.t('consignmentSettlement.chooseValidConsignmentSettlementPosting') };
  const s = input.settlement as Partial<ConsignmentSettlementMeta>;
  if (!s.locationId || typeof s.locationId !== 'string') {
    return { status: 400, message: stockShared.t('consignmentSettlement.consignmentSettlementBillMustName') };
  }
  if (!s.vendorId || s.vendorId !== input.vendorId) {
    return { status: 400, message: stockShared.t('consignmentSettlement.consignmentSettlementBillVendoridMust') };
  }
  if (!Array.isArray(s.saleTxIds) || s.saleTxIds.length === 0) {
    return { status: 400, message: stockShared.t('consignmentSettlement.consignmentSettlementBillMustList') };
  }
  const uniqueIds = new Set(s.saleTxIds);
  if (uniqueIds.size !== s.saleTxIds.length) {
    return { status: 400, message: stockShared.t('consignmentSettlement.duplicateSaletxidsConsignmentSettlementBill') };
  }

  const claimed = claimedConsignmentSaleTxIds(input.bills, input.currentBillId);
  for (const txId of s.saleTxIds) {
    const other = claimed.get(txId);
    if (other) {
      return { status: 409, message: stockShared.t('consignmentSettlement.consignedSaleAlreadyIncludedSettlement', { txId, other }) };
    }
  }

  const reversed = new Set(
    input.transactions
      .filter(t => t.metadata?.isReversal && isPostable(t))
      .map(t => String(t.metadata?.reversesTxId || t.metadata?.reversedTransactionId || '')),
  );
  const byId = new Map(input.transactions.map(t => [t.id, t]));
  let expectedAccrued = 0;
  let expectedUnits = 0;
  for (const txId of s.saleTxIds) {
    const tx = byId.get(txId);
    if (!tx || !isPostable(tx) || tx.metadata?.isReversal || reversed.has(tx.id) || tx.metadata?.type !== CONSIGNMENT_COGS_TYPE) {
      return { status: 409, message: stockShared.t('consignmentSettlement.consignedSaleMissingWasReversed', { txId }) };
    }
    if (String(tx.metadata?.consignmentLocationId || '') !== s.locationId || String(tx.metadata?.vendorId || '') !== s.vendorId) {
      return { status: 400, message: stockShared.t('consignmentSettlement.consignedSaleDoesNotBelong', { txId, locationId: s.locationId }) };
    }
    const saleDate = String(tx.date || '').slice(0, 10);
    if (!isIsoDate(saleDate) || input.postingDate < saleDate) {
      return { status: 409, message: stockShared.t('consignmentSettlement.consignmentSettlementCannotPrecedeSale', { txId, saleDate }) };
    }
    expectedAccrued += Math.round(Number(tx.metadata?.accruedBaseCents ?? tx.totalAmountCents) || 0);
    expectedUnits = round6(expectedUnits + (Number(tx.metadata?.units) || 0));
  }

  if (Math.round(Number(s.accruedBaseCents) || 0) !== expectedAccrued) {
    return {
      status: 400,
      message: stockShared.t('consignmentSettlement.consignmentSettlementAccruedbasecentsDoesNot', { accruedBase: String(s.accruedBaseCents), expectedAccrued }),
    };
  }
  if (round6(Number(s.units) || 0) !== expectedUnits) {
    return {
      status: 400,
      message: stockShared.t('consignmentSettlement.consignmentSettlementUnitsDoNot', { units: String(s.units), expectedUnits }),
    };
  }
  return null;
}
