import { validStandardCost } from '../lib/standardCostSettings';
import { isConsignorInvoiceLine } from '../lib/consignmentStock';
import { averageAfter, REPOST_COGS_TYPE, unitCostMicroCentsOf, valueOfUnits } from '../lib/averageCost';
import { canonicalJson } from '../lib/auditHashChain';
import type { ChartAccount, DimensionNode, InventoryItem, Invoice, Transaction, TransactionLine } from '../types';

/** metadata.type of the cost-of-goods-sold entry posted for one invoice line. */
export const INVOICE_COGS_TYPE = 'invoice-cogs-auto';

export const COGS_ACCOUNTS_MISSING =
  'Add an Inventory account and a Cost of Goods Sold account to record the cost of items sold.';

/** INV-01: the cost of a line is not on the invoice yet and not known on the item either. */
export const COGS_COST_UNKNOWN =
  'The cost of goods sold could not be determined: the item has no cost recorded. Add the item cost on Inventory, save the invoice again, or post the cost of goods manually.';

export interface CogsEntry {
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
  metadata: {
    invoiceId: string;
    type: typeof INVOICE_COGS_TYPE;
    cogsForInvoiceId: string;
    cogsForLineId: string;
    inventoryItemId: string;
    quantity: number;
    /** M-21 step 2: the cost was the item's standard, not its moving average */
    standard?: boolean;
    /** M-21 step 2: the standard the cost was posted at (so a repost keeps the original basis) */
    standardCostCents?: number;
    /** M-21 step 2: the units covered by the recorded basis (the whole quantity when no later edit
     * added units at the then-current standard) */
    standardQty?: number;
    /** M-21 step 2: every historical cost cohort of the line, oldest first, as posted (each with the
     * standard it was posted at and how many units it covers) — the accumulated basis a later repost
     * keeps, so an amended sale remembers every standard its units were already posted at */
    standards?: Array<{ standardCostCents: number; quantity: number }>;
    /** W-01: the invoice line's Location label, where the units left from */
    locationId?: string;
    /** DIM-2 phase 3: the customer the units went to */
    customerId?: string;
  };
  lines: TransactionLine[];
}

export interface InvoiceCogsPlan {
  entries: CogsEntry[];
  /** Set when some item lines have a cost but it could not be posted; the invoice is flagged. */
  pendingReason?: string;
}

export interface InvoiceCogsInput {
  invoiceId: string;
  invoice: Partial<Invoice>;
  date: string;
  uid: string;
  workspaceId: string;
  /** The workspace (base) currency: inventory is valued in it. */
  baseCurrency: string;
  inventoryAccount?: Pick<ChartAccount, 'id' | 'name'>;
  cogsAccount?: Pick<ChartAccount, 'id' | 'name'>;
  items: Array<Pick<InventoryItem, 'id' | 'name' | 'unitCostCents' | 'unitCostMicroCents' | 'standardCostCents' | 'itemType'> & { quantityAtHand?: number }>;
  /** what this invoice sold before it was saved again: those units come back at their cost before the new ones go out
   * (null: sold at a standard, which leaves the average alone) */
  comingBack?: Array<{ itemId: string; quantity: number; valueCents: number | null }>;
  /** ... and what the goods of each of its lines cost when they left (`costsAsPosted`): the same goods keep that */
  originalCosts?: Map<string, OriginalCost>;
  /** BF-05 phase 2: Location label values so lines from `'from-supplier'` locations skip owned Inventory COGS */
  dimensionNodes?: DimensionNode[];
  /** M-21 step 2: the workspace posts at standard, so the cost of goods relieves stock at the item's standard */
  postAtStandard?: boolean;
  /** M-21 step 2: the historical basis each existing sale line was already posted at (lineId → the
   * item it was posted for plus the cohorts of standard-and-quantity, oldest first), so an edit/repost
   * of an unchanged sale line keeps its original carrying basis instead of repricing it at the item's
   * current standard — and a line re-pointed at a different item does not inherit that basis */
  originalStandards?: Map<string, { itemId: string; cohorts: Array<{ standardCostCents: number; quantity: number }> }>;
}

export interface OriginalCost {
  itemId: string;
  quantity: number;
  /** the cost of goods in the books for the line now: its entry and every correction of it since */
  costCents: number;
  /** its entry alone, as first posted */
  postedCents: number;
  /** the cost the line named when it was posted, in millionths of a cent; null when it named none, undefined before 24 December */
  namedMicro?: number | null;
}

/**
 * What the goods of each invoice line cost when they left, from the invoice's entries that stand. An invoice saved again
 * (a text, a branch, a price) keeps that: today's average has nothing to do with goods sold in March.
 */
export function costsAsPosted(standing: ReadonlyArray<{ id?: string; totalAmountCents?: number; metadata?: Record<string, unknown> }>): Map<string, OriginalCost> {
  const corrected = new Map<string, number>();
  for (const { metadata } of standing) {
    const of = metadata?.correctsTxId;
    if (typeof of === 'string') corrected.set(of, (corrected.get(of) || 0) - (Number(metadata?.stockValueCents) || 0));
  }
  const costs = new Map<string, OriginalCost>(), twice = new Set<string>();
  for (const { id, totalAmountCents, metadata } of standing) {
    if (metadata?.type !== INVOICE_COGS_TYPE || metadata.standard === true) continue;
    const { cogsForLineId, inventoryItemId, quantity } = metadata;
    if (typeof cogsForLineId !== 'string' || typeof inventoryItemId !== 'string' || !(Number(quantity) > 0)) continue;
    const postedCents = Math.abs(Number(totalAmountCents) || 0);
    if (costs.has(cogsForLineId)) twice.add(cogsForLineId);
    const { namedCostMicro } = metadata;
    costs.set(cogsForLineId, { itemId: inventoryItemId, quantity: Number(quantity), postedCents, costCents: postedCents + (corrected.get(String(id)) || 0),
      ...(namedCostMicro === null || typeof namedCostMicro === 'number' ? { namedMicro: namedCostMicro } : {}) });
  }
  // two lines under one id (a caller of the API may send them): nothing says which goods were whose
  twice.forEach(id => costs.delete(id));
  return costs;
}

type CostEntry = { date?: string; totalAmountCents?: number; currency?: string; metadata?: Record<string, unknown>; lines?: ReadonlyArray<{ accountId: string; amountCents: number; dimensions?: Record<string, string> }> };

/** Whether a stored cost entry says all that a new one would: the same goods of the same line, day, cost, accounts and labels. */
export function sameCostEntry(stored: CostEntry, planned: CostEntry): boolean {
  if (stored.metadata?.type !== INVOICE_COGS_TYPE || stored.metadata.cogsForLineId !== planned.metadata?.cogsForLineId) return false;
  const facts = ({ date, totalAmountCents, currency, metadata = {}, lines = [] }: CostEntry, keys: string[]) =>
    canonicalJson([String(date).slice(0, 10), totalAmountCents, currency, keys.map(key => metadata[key] ?? null), lines.map(l => [l.accountId, l.amountCents, l.dimensions || {}])]);
  // an entry from before 24 December does not say which cost its line named: that alone is no reason to post it anew
  const saysNamed = stored.metadata.namedCostMicro !== undefined;
  const keys = [...new Set([...Object.keys(planned.metadata || {}), 'standard', 'standards', 'standardCostCents', 'standardQty', 'locationId', 'customerId'])].filter(key => saysNamed || key !== 'namedCostMicro');
  return facts(stored, keys) === facts(planned, keys);
}

/**
 * What the invoice sold before it was saved again: each sale at its cost with the corrections of that cost (repost),
 * which are undone with it. One move per sale, as the server undoes them: a correction on its own says nothing while the
 * shelf is empty, and the entries come in no particular order.
 */
export function salesComingBack(live: readonly Transaction[]): NonNullable<InvoiceCogsInput['comingBack']> {
  return live.flatMap((sale): NonNullable<InvoiceCogsInput['comingBack']> => {
    const meta = sale.metadata as { type?: string; inventoryItemId?: string; quantity?: number; standard?: boolean } | undefined;
    if (meta?.type !== INVOICE_COGS_TYPE || !meta.inventoryItemId) return [];
    if (meta.standard) return [{ itemId: meta.inventoryItemId, quantity: Number(meta.quantity) || 0, valueCents: null }];
    const corrected = live.reduce((sum, t) => (t.metadata?.type === REPOST_COGS_TYPE && t.metadata.correctsTxId === sale.id && t.metadata.itemId === meta.inventoryItemId
      ? sum + (Number(t.metadata.stockValueCents) || 0) : sum), 0);
    return [{ itemId: meta.inventoryItemId, quantity: Number(meta.quantity) || 0, valueCents: sale.totalAmountCents - corrected }];
  });
}

/**
 * The cost-of-goods-sold entries for an invoice: one per line that sells an inventory item
 * with a known unit cost (DR Cost of Goods Sold, CR Inventory, quantity × unit cost in the base
 * currency; the invoice's exchange rate does not apply to inventory cost). The server lowers the
 * item's stock when it records the entry and raises it back when the entry is reversed.
 *
 * A zero cost and an unknown cost are not the same (INV-01): a line that sells an item whose cost is
 * genuinely zero (or waived on the line) still ships stock, so it gets a zero-value entry that moves
 * it out. When the cost is unknown, no entry is planned and `pendingReason` flags the invoice for
 * review. The moving average is read at micro-cent precision (INV-02), so selling a fractionally
 * priced lot takes the whole lot's value out of Inventory.
 * Missing accounts never block the invoice: nothing is posted and `pendingReason` says why.
 * A catalog service item (`itemType: 'service'`) is never stock, even when an invoice line names it.
 */
export function planInvoiceCogs(input: InvoiceCogsInput): InvoiceCogsPlan {
  const { invoiceId, invoice, date, uid, workspaceId, baseCurrency, inventoryAccount, cogsAccount } = input;
  const itemById = new Map(input.items.map(i => [i.id, i]));
  const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  // the count and the average as this invoice's lines leave them, one after the other: an item on two lines costs what
  // both take together, to the cent
  const shelf = new Map(input.items.map(i => [i.id, { quantity: Number(i.quantityAtHand) || 0, micro: unitCostMicroCentsOf(i) }]));
  // (no value: units at a standard, which leave the average, the actual cost, alone: as the server books them)
  const move = (itemId: string, quantity: number, valueCents: number | null) => {
    const now = shelf.get(itemId);
    if (now) shelf.set(itemId, { quantity: now.quantity + quantity, micro: valueCents === null ? now.micro : averageAfter(now.quantity, now.micro, quantity, valueCents) });
  };
  for (const back of input.comingBack || []) move(back.itemId, back.quantity, back.valueCents);
  // INV-02: the exact unit cost in millionths of a cent: an explicit line cost wins, then the item's average
  const microCostOf = (line: NonNullable<Invoice['items']>[number], item: InvoiceCogsInput['items'][number] | undefined): number | undefined => {
    if (finite(line.unitCostMicroCents)) return Math.round(line.unitCostMicroCents);
    if (finite(line.unitCostCents)) return Math.round(line.unitCostCents * 1_000_000);
    return item && (finite(item.unitCostCents) || finite(item.unitCostMicroCents)) ? shelf.get(item.id)?.micro : undefined;
  };
  const namedMicroOf = (line: NonNullable<Invoice['items']>[number]): number | null =>
    finite(line.unitCostMicroCents) ? Math.round(line.unitCostMicroCents) : finite(line.unitCostCents) ? Math.round(line.unitCostCents * 1_000_000) : null;
  // Goods that left with a line before keep the cost they left at, unless a person changed the cost on the line since. A sale
  // booked at nothing, ahead of its purchase, has no cost to keep. All of them leave before any unit is added: an added unit
  // is one of those still on the shelf, whichever line it is on.
  const keptOf = new Map<unknown, { quantity: number; costCents: number }>();
  const taken = new Map<string, number>(); // of each line's goods: two lines under one id share them
  // API callers may send stock item lines without their own id: the line's position still names it for its cost entry
  const lineKeyOf = (line: NonNullable<Invoice['items']>[number], index: number): string => line.id || `__no_id_${index}`;
  // Lines saved before stored ids existed were named by their position (`__no_id_<index>` for cost
  // entries, `position-<index>` for consignment accruals). A stored id generated from that prior
  // position (`<invoice>__line_<priorIndex>`) therefore aliases back to those legacy keys, so a
  // historical sale keeps its cost basis when the line is reordered or first gains a stored id.
  const legacyKeysOf = (line: NonNullable<Invoice['items']>[number], index: number): string[] => {
    const keys = [lineKeyOf(line, index)];
    if (!line.id) keys.push(`position-${index}`);
    else {
      const generated = /__line_(\d+)(?:_x*)?$/.exec(line.id);
      if (generated) keys.push(`__no_id_${generated[1]}`, `position-${generated[1]}`);
    }
    return [...new Set(keys)];
  };
  const originalFrom = <T,>(map: ReadonlyMap<string, T> | undefined, line: NonNullable<Invoice['items']>[number], index: number): { key: string; value: T } | undefined => {
    if (!map) return undefined;
    for (const key of legacyKeysOf(line, index)) {
      const value = map.get(key);
      if (value) return { key, value };
    }
    return undefined;
  };
  for (const [index, line] of (input.postAtStandard ? [] : invoice.items || []).entries()) {
    const found = originalFrom(input.originalCosts, line, index);
    const left = found?.value, quantity = Number(line.quantity);
    // A line whose catalog item has since become a service keeps the units it already sold at their
    // recorded cost (below); only a genuinely new service sale has no original cost to keep.
    if (!left || !found || left.itemId !== line.itemId || !(quantity > 0) || left.costCents === 0 || originalFrom(input.originalStandards, line, index) || isConsignorInvoiceLine(line, input.dimensionNodes)) continue;
    const key = found.key;
    const named = namedMicroOf(line);
    if (left.namedMicro === undefined ? named !== null && valueOfUnits(left.quantity, named) !== left.postedCents : named !== left.namedMicro) continue;
    const before = taken.get(key) ?? 0, units = Math.min(quantity, left.quantity - before);
    if (!(units > 0)) continue;
    taken.set(key, before + units);
    const costOf = (count: number) => Math.round(left.costCents * count / left.quantity), costCents = costOf(before + units) - costOf(before);
    keptOf.set(line, { quantity: units, costCents });
    move(left.itemId, -units, -costCents);
  }
  let itemLines = 0;
  let unknownCost = 0;
  const costed = (invoice.items || []).flatMap((line, index) => {
    if (!line.itemId) return [];
    if (isConsignorInvoiceLine(line, input.dimensionNodes)) return [];
    const lineKey = lineKeyOf(line, index);
    const quantity = Number(line.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) return [];
    const item = itemById.get(line.itemId);
    // M-21 step 2: with the workspace posting at standard, the cost of goods is quantity × the item's
    // standard; without it (or with no standard), the moving average as before. An existing sale line
    // being reposted keeps the historical basis it was already posted at: each recorded cohort is
    // valued at its own standard (consumed oldest first), and only units a later edit added are valued
    // at the item's current standard — so amending a sale after a standard change does not reprice the
    // units it was already posted for, and a second amendment keeps the basis of the first as well.
    const recordedEntry = originalFrom(input.originalStandards, line, index)?.value;
    // the recorded basis is only the line's own: a line whose item was replaced keeps the new item's
    // basis and never inherits the previous item's carrying value
    const cohorts = recordedEntry && recordedEntry.itemId === line.itemId ? recordedEntry.cohorts : undefined;
    let remaining = quantity;
    let historicalCost = 0;
    const atHistoricalCohorts: Array<{ standardCostCents: number; quantity: number }> = [];
    for (const cohort of cohorts || []) {
      if (validStandardCost(cohort.standardCostCents) === null || !Number.isFinite(cohort.quantity) || cohort.quantity <= 0) continue;
      const take = Math.min(remaining, Math.max(0, cohort.quantity));
      if (take <= 0) continue;
      historicalCost += Math.round(take * (cohort.standardCostCents as number));
      remaining -= take;
      atHistoricalCohorts.push({ standardCostCents: cohort.standardCostCents, quantity: take });
    }
    const atHistorical = quantity - remaining;
    // The server classifies stock itself: a catalog service item is never stock for a new sale, even
    // if a line names it. But a line that already sold stock before the item became a service keeps
    // exactly those historical units at their recorded basis; units added since are a service sale
    // and post no cost of goods, so a notes-only repost cannot put sold goods back on the shelf.
    if (item?.itemType === 'service') {
      const keptHistorical = keptOf.get(line);
      if (atHistorical > 0) {
        itemLines += 1;
        move(line.itemId, -atHistorical, null);
        return [{ line, itemId: line.itemId, lineId: lineKey, quantity: atHistorical, costCents: historicalCost, atHistorical, hasHistoricalBasis: true, cohorts: atHistoricalCohorts, standard: true, standardCost: atHistoricalCohorts[0]?.standardCostCents ?? null }];
      }
      if (keptHistorical && keptHistorical.quantity > 0) {
        itemLines += 1;
        return [{ line, itemId: line.itemId, lineId: lineKey, quantity: keptHistorical.quantity, costCents: keptHistorical.costCents, atHistorical: 0, hasHistoricalBasis: false, cohorts: [] as Array<{ standardCostCents: number; quantity: number }>, standard: false, standardCost: null }];
      }
      const original = originalFrom(input.originalCosts, line, index)?.value;
      if (original && original.itemId === line.itemId && original.costCents === 0) {
        const named = namedMicroOf(line);
        const namedMatches = original.namedMicro === undefined
          ? named === null || valueOfUnits(original.quantity, named) === original.postedCents
          : named === original.namedMicro;
        const historicalQty = Math.min(quantity, original.quantity);
        if (namedMatches && historicalQty > 0) {
          itemLines += 1;
          move(line.itemId, -historicalQty, 0);
          return [{ line, itemId: line.itemId, lineId: lineKey, quantity: historicalQty, costCents: 0, atHistorical: 0, hasHistoricalBasis: false, cohorts: [] as Array<{ standardCostCents: number; quantity: number }>, standard: false, standardCost: null }];
        }
      }
      return [];
    }
    itemLines += 1;
    const atCurrent = remaining;
    const currentBasis = input.postAtStandard ? validStandardCost(item?.standardCostCents) : null;
    const { quantity: kept, costCents: keptCost } = keptOf.get(line) ?? { quantity: 0, costCents: 0 };
    const added = atCurrent - kept;
    // INV-01: the units at the current basis have a known cost when there is a standard, a line cost
    // or an item cost (zero included); otherwise the cost is unknown and the line is flagged
    const currentMicro = added > 0 ? (currentBasis !== null ? currentBasis * 1_000_000 : microCostOf(line, item)) : 0;
    const costKnown = added <= 0 || currentMicro !== undefined;
    if (!costKnown) { unknownCost += 1; return []; }
    const addedCost = valueOfUnits(added, currentMicro as number);
    const costCents = historicalCost + keptCost + addedCost;
    const standard = atHistorical > 0 ? (atHistoricalCohorts[0]?.standardCostCents ?? null) : currentBasis;
    // the entry of a line at a standard, wholly or in part, is one move at a standard
    if (standard !== null) move(line.itemId, -quantity, null);
    else if (added > 0) move(line.itemId, -added, -addedCost);
    // a recorded basis only exists for lines that already had a cost-of-goods entry; a fresh sale has
    // no historical basis, and its whole quantity is at the current standard (no cohort markers)
    const hasHistoricalBasis = recordedEntry !== undefined && cohorts !== undefined && cohorts.length > 0;
    // the cohorts the entry records are the whole basis the next repost sees: the historical ones plus
    // the cohort the units added by this posting were just priced at (the current standard)
    const recordedCohorts = atCurrent > 0 && currentBasis !== null
      ? [...atHistoricalCohorts, { standardCostCents: currentBasis, quantity: atCurrent }]
      : atHistoricalCohorts;
    return [{ line, itemId: line.itemId, lineId: lineKey, quantity, costCents, atHistorical, hasHistoricalBasis, cohorts: recordedCohorts, standard: standard !== null, standardCost: standard }];
  });

  // missing accounts never block the invoice: nothing posts and the reason says why (only when the
  // invoice actually sells stock — a service-only invoice has nothing that needs them)
  if (itemLines === 0) return { entries: [] };
  if (!inventoryAccount || !cogsAccount) return { entries: [], pendingReason: COGS_ACCOUNTS_MISSING };
  // a line ships stock when its cost is known (a zero-cost item still leaves the shelf); an unknown
  // cost ships nothing and flags the invoice for review
  const pendingReason = unknownCost > 0 ? COGS_COST_UNKNOWN : undefined;
  if (costed.length === 0) return { entries: [], ...(pendingReason ? { pendingReason } : {}) };

  const now = new Date().toISOString();
  const entries = costed.map(({ line, itemId, lineId, quantity, costCents, atHistorical, hasHistoricalBasis, cohorts, standardCost }): CogsEntry => {
    const name = itemById.get(itemId)?.name || line.description || 'item';
    return {
      uid,
      workspaceId,
      date,
      description: `Cost of goods sold: ${name} × ${quantity} (Invoice ${invoice.number || invoiceId})`,
      totalAmountCents: costCents,
      currency: baseCurrency,
      exchangeRate: 1,
      status: 'completed',
      type: 'actual',
      createdAt: now,
      metadata: { invoiceId, type: INVOICE_COGS_TYPE, cogsForInvoiceId: invoiceId, cogsForLineId: lineId, inventoryItemId: itemId, quantity, ...(standardCost === null ? { namedCostMicro: namedMicroOf(line) } : {}), ...(standardCost !== null ? { standard: true, standardCostCents: standardCost, ...(hasHistoricalBasis && atHistorical < quantity ? { standardQty: atHistorical } : {}) } : {}), ...(hasHistoricalBasis ? { standards: cohorts } : {}), ...(line.dimensions?.location ? { locationId: line.dimensions.location } : {}), ...(invoice.customerId ? { customerId: invoice.customerId } : {}) },
      lines: [
        // the invoice line's labels (BF-09) go with its cost, so margin by project or location adds up
        { accountId: cogsAccount.id, accountName: cogsAccount.name, amountCents: costCents, debitCents: costCents, creditCents: 0, description: `Cost of ${name}`, ...(line.dimensions ? { dimensions: line.dimensions } : {}) },
        { accountId: inventoryAccount.id, accountName: inventoryAccount.name, amountCents: -costCents, debitCents: 0, creditCents: costCents, description: `Inventory out: ${name}`, ...(line.dimensions ? { dimensions: line.dimensions } : {}) },
      ],
    };
  });
  return { entries, ...(pendingReason ? { pendingReason } : {}) };
}
