import { validStandardCost } from '../lib/standardCostSettings';
import { isConsignorInvoiceLine } from '../lib/consignmentStock';
import type { ChartAccount, DimensionNode, InventoryItem, Invoice, TransactionLine } from '../types';

export const INVOICE_COGS_TYPE = 'invoice-cogs-auto';

export const COGS_ACCOUNTS_MISSING =
  'Add an Inventory account and a Cost of Goods Sold account to record the cost of items sold.';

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
    standard?: boolean;
    standardCostCents?: number;
    standardQty?: number;
    standards?: Array<{ standardCostCents: number; quantity: number }>;
    locationId?: string;
    customerId?: string;
  };
  lines: TransactionLine[];
}

export interface InvoiceCogsPlan {
  entries: CogsEntry[];
  pendingReason?: string;
}

export interface InvoiceCogsInput {
  invoiceId: string;
  invoice: Partial<Invoice>;
  date: string;
  uid: string;
  workspaceId: string;
  baseCurrency: string;
  inventoryAccount?: Pick<ChartAccount, 'id' | 'name'>;
  cogsAccount?: Pick<ChartAccount, 'id' | 'name'>;
  items: Pick<InventoryItem, 'id' | 'name' | 'unitCostCents' | 'unitCostMicroCents' | 'standardCostCents'>[];
  dimensionNodes?: DimensionNode[];
  postAtStandard?: boolean;
  originalStandards?: Map<string, { itemId: string; cohorts: Array<{ standardCostCents: number; quantity: number }> }>;
}

export function planInvoiceCogs(input: InvoiceCogsInput): InvoiceCogsPlan {
  const { invoiceId, invoice, date, uid, workspaceId, baseCurrency, inventoryAccount, cogsAccount } = input;
  const itemById = new Map(input.items.map(i => [i.id, i]));
  const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  const microCostOf = (line: NonNullable<Invoice['items']>[number], item: InvoiceCogsInput['items'][number] | undefined): number | undefined => {
    if (finite(line.unitCostMicroCents)) return Math.round(line.unitCostMicroCents);
    if (finite(line.unitCostCents)) return Math.round(line.unitCostCents * 1_000_000);
    const itemCents = finite(item?.unitCostCents) ? Math.round(item!.unitCostCents) : undefined;
    const itemMicro = finite(item?.unitCostMicroCents) ? Math.round(item!.unitCostMicroCents) : undefined;
    if (itemMicro !== undefined && (itemCents === undefined || Math.round(itemMicro / 1_000_000) === itemCents)) return itemMicro;
    return itemCents !== undefined ? itemCents * 1_000_000 : undefined;
  };
  let itemLines = 0;
  let unknownCost = 0;
  const costed = (invoice.items || []).flatMap(line => {
    if (!line.itemId || !line.id) return [];
    if (isConsignorInvoiceLine(line, input.dimensionNodes)) return [];
    const quantity = Number(line.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) return [];
    itemLines += 1;
    const item = itemById.get(line.itemId);
    const recordedEntry = input.originalStandards?.get(line.id);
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
    const atCurrent = remaining;
    const currentBasis = input.postAtStandard ? validStandardCost(item?.standardCostCents) : null;
    const currentMicro = atCurrent > 0 ? (currentBasis !== null ? currentBasis * 1_000_000 : microCostOf(line, item)) : 0;
    const costKnown = atCurrent <= 0 || currentMicro !== undefined;
    if (!costKnown) { unknownCost += 1; return []; }
    const currentCost = Math.round((atCurrent * (currentMicro as number)) / 1_000_000);
    const costCents = historicalCost + currentCost;
    const standard = atHistorical > 0 ? (atHistoricalCohorts[0]?.standardCostCents ?? null) : currentBasis;
    const hasHistoricalBasis = recordedEntry !== undefined && cohorts !== undefined && cohorts.length > 0;
    const recordedCohorts = atCurrent > 0 && currentBasis !== null
      ? [...atHistoricalCohorts, { standardCostCents: currentBasis, quantity: atCurrent }]
      : atHistoricalCohorts;
    return [{ line, itemId: line.itemId, lineId: line.id, quantity, costCents, atHistorical, hasHistoricalBasis, cohorts: recordedCohorts, standard: standard !== null, standardCost: standard }];
  });

  if (itemLines === 0) return { entries: [] };
  if (!inventoryAccount || !cogsAccount) return { entries: [], pendingReason: COGS_ACCOUNTS_MISSING };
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
      metadata: { invoiceId, type: INVOICE_COGS_TYPE, cogsForInvoiceId: invoiceId, cogsForLineId: lineId, inventoryItemId: itemId, quantity, ...(standardCost !== null ? { standard: true, standardCostCents: standardCost, ...(hasHistoricalBasis && atHistorical < quantity ? { standardQty: atHistorical } : {}) } : {}), ...(hasHistoricalBasis ? { standards: cohorts } : {}), ...(line.dimensions?.location ? { locationId: line.dimensions.location } : {}), ...(invoice.customerId ? { customerId: invoice.customerId } : {}) },
      lines: [
        { accountId: cogsAccount.id, accountName: cogsAccount.name, amountCents: costCents, debitCents: costCents, creditCents: 0, description: `Cost of ${name}`, ...(line.dimensions ? { dimensions: line.dimensions } : {}) },
        { accountId: inventoryAccount.id, accountName: inventoryAccount.name, amountCents: -costCents, debitCents: 0, creditCents: costCents, description: `Inventory out: ${name}` },
      ],
    };
  });
  return { entries, ...(pendingReason ? { pendingReason } : {}) };
}
