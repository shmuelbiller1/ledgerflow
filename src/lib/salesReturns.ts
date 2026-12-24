/**
 * Sales returns (BF-06): goods a customer sends back, on the credit note for them. A credit note
 * linked to an invoice may list, for each stock line of that invoice, how many came back. Posting
 * puts those units back into stock at the cost they left at (the invoice line's own cost-of-goods-
 * sold entry), once: DR Inventory, CR Cost of goods sold. A line can't take back more than was sold
 * on it, less what earlier returns took back; the server checks that again
 * (src/server/services/cogsStockService.ts), records each return in the stock history, and voiding
 * or editing the credit note reverses its returns like any other entry.
 */
import type { CreditNote, Invoice, Transaction, TransactionLine } from '../types';
import { INVOICE_COGS_TYPE } from '../services/invoiceCogs';
import { isPostable } from './txFilters';
import { tradeShared } from '../locales/areas/trade-shared';

export const SALES_RETURN_TYPE = 'credit-return-auto';

export interface ReturnedGoods {
  /** the invoice line the goods were sold on */
  invoiceLineId: string;
  itemId: string;
  quantity: number;
}

export interface ReturnableLine {
  invoiceLineId: string;
  itemId: string;
  description: string;
  sold: number;
  returned: number;
  returnable: number;
  /** the cost per unit when it left stock, in home-currency cents */
  unitCostCents: number;
  /** the sale's total cost of goods, in home-currency cents (unitCostCents is rounded from it) */
  saleTotalCents?: number;
  /** the cost of goods already restored by earlier returns of this line, in home-currency cents */
  returnedCents?: number;
  /** M-21 step 2: the sale was posted at the item's standard cost (not the moving average) */
  saleStandard?: boolean;
  /** the price per unit on the invoice, in the invoice's currency */
  unitPriceCents: number;
  /** W-01: where the units left from; they come back there */
  locationId?: string;
  /** the labels the sale's cost was posted with; the cost comes back with them */
  dimensions?: Record<string, string>;
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** Entries still in force: postable, not a reversal, not reversed by another entry of the ledger. */
function inForce(entries: Transaction[], ledger: Transaction[]): Transaction[] {
  // a reversal need not name the invoice (a voided credit note's reversal names only the credit note)
  const reversed = new Set(ledger.map(t => t.metadata?.reversesTxId).filter(Boolean));
  return entries.filter(t => isPostable(t) && !t.metadata?.isReversal && !t.reversalEventId && !reversed.has(t.id));
}

/**
 * The lines of an invoice whose goods left stock (they have a cost-of-goods-sold entry), with what
 * was sold, what earlier returns took back, and what can still come back. `ledger` holds the entries
 * of this invoice (its cost-of-goods-sold entries and the returns against it, with their reversals).
 */
export function returnableLines(invoice: Pick<Invoice, 'id' | 'items'>, ledger: Transaction[], exceptCreditNoteId?: string): ReturnableLine[] {
  const entries = inForce(ledger.filter(t => t.metadata?.invoiceId === invoice.id), ledger);
  return (invoice.items || []).flatMap(line => {
    if (!line.itemId || !line.id) return [];
    const sale = entries.find(t => t.metadata?.type === INVOICE_COGS_TYPE && t.metadata?.cogsForLineId === line.id);
    if (!sale) return [];
    const sold = Number(sale.metadata?.quantity) || 0;
    if (sold <= 0) return [];
    const soldFor = (sale.lines || []).find(l => l.dimensions && Object.keys(l.dimensions).length > 0)?.dimensions;
    const earlierReturns = entries
      .filter(t => t.metadata?.type === SALES_RETURN_TYPE && t.metadata?.returnForLineId === line.id && t.metadata?.creditNoteId !== exceptCreditNoteId);
    const returned = round6(earlierReturns.reduce((s, t) => s + (Number(t.metadata?.quantity) || 0), 0));
    const returnedCents = earlierReturns.reduce((s, t) => s + Math.abs(Number(t.totalAmountCents) || 0), 0);
    return [{
      invoiceLineId: line.id, itemId: line.itemId, description: line.description || '',
      sold, returned, returnable: Math.max(0, round6(sold - returned)),
      unitCostCents: Math.round(Math.abs(Number(sale.totalAmountCents) || 0) / sold),
      saleTotalCents: Math.abs(Number(sale.totalAmountCents) || 0),
      returnedCents,
      unitPriceCents: Number(line.rateCents) || 0,
      ...(sale.metadata?.standard === true ? { saleStandard: true } : {}),
      ...(typeof sale.metadata?.locationId === 'string' && sale.metadata.locationId ? { locationId: sale.metadata.locationId } : {}),
      ...(soldFor ? { dimensions: soldFor } : {}),
    }];
  });
}

/** Why these returned goods can't be recorded, or null. */
export function returnProblem(goods: ReturnedGoods[], lines: ReturnableLine[]): string | null {
  for (const g of goods) {
    const line = lines.find(l => l.invoiceLineId === g.invoiceLineId);
    if (!line || line.itemId !== g.itemId) return tradeShared.t('salesReturns.goodsCanBeReturnedOnly');
    if (!Number.isFinite(g.quantity) || g.quantity < 0 || round6(g.quantity) !== g.quantity) return tradeShared.t('salesReturns.enterHowManyCameBack', { description: line.description || 'the item' });
    if (g.quantity > line.returnable) return tradeShared.t('salesReturns.onlyCanComeBackSold', { returnable: line.returnable, description: line.description || 'the item', sold: line.sold, returned: line.returned });
  }
  return null;
}

/** The entries a credit note's returned goods post: stock back in at the cost it left at. */
export function planReturnEntries(input: {
  creditNote: Pick<CreditNote, 'id' | 'number' | 'invoiceId' | 'date'> & { returnedGoods?: ReturnedGoods[]; customerId?: string };
  lines: ReturnableLine[];
  uid: string;
  workspaceId: string;
  baseCurrency: string;
  inventoryAccount: { id: string; name: string };
  cogsAccount: { id: string; name: string };
}): Array<Omit<Transaction, 'id'>> {
  const { creditNote, lines } = input;
  // what this credit note has already brought back per line (one note may list a line more than once)
  const progress = new Map<string, { quantity: number; cents: number }>();
  return (creditNote.returnedGoods || []).flatMap(g => {
    const line = lines.find(l => l.invoiceLineId === g.invoiceLineId);
    if (!line || !(g.quantity > 0)) return [];
    // the sale's recorded cost is allocated exactly: the returns of a line restore the cumulative share
    // of its total cost less what earlier returns already restored, so the cent remainders land on the
    // last return and a full return gives back exactly what the sale took (never a re-rounded unit cost
    // times the quantity, which loses or adds cents on fractionally priced lots)
    const before = progress.get(line.invoiceLineId) ?? { quantity: line.returned, cents: line.returnedCents ?? Math.round(line.returned * line.unitCostCents) };
    const quantityAfter = round6(before.quantity + g.quantity);
    const total = line.saleTotalCents ?? Math.round(line.sold * line.unitCostCents);
    const cumulative = line.sold > 0 && quantityAfter >= line.sold ? total : Math.round(total * quantityAfter / Math.max(line.sold, quantityAfter));
    const cents = Math.max(0, cumulative - before.cents);
    progress.set(line.invoiceLineId, { quantity: quantityAfter, cents: before.cents + cents });
    // a zero-cost return still brings its units back to stock: the entry carries the quantity at zero
    // value, as the zero-cost sale that shipped them did
    const name = line.description || 'item';
    const labels = line.dimensions ? { dimensions: line.dimensions } : {};
    const entryLines: TransactionLine[] = [
      { accountId: input.inventoryAccount.id, accountName: input.inventoryAccount.name, amountCents: cents, debitCents: cents, creditCents: 0, description: `Returned to stock: ${name}`, ...labels },
      { accountId: input.cogsAccount.id, accountName: input.cogsAccount.name, amountCents: -cents, debitCents: 0, creditCents: cents, description: `Cost of ${name} returned`, ...labels },
    ];
    return [{
      uid: input.uid, workspaceId: input.workspaceId, date: creditNote.date,
      description: `Goods returned: ${name} × ${g.quantity} (Credit note ${creditNote.number || creditNote.id})`,
      totalAmountCents: cents, currency: input.baseCurrency, exchangeRate: 1, status: 'completed', type: 'actual', createdAt: new Date().toISOString(),
      metadata: { type: SALES_RETURN_TYPE, creditNoteId: creditNote.id, invoiceId: creditNote.invoiceId, returnForLineId: g.invoiceLineId, inventoryItemId: g.itemId, quantity: g.quantity, ...(line.saleStandard ? { standard: true } : {}), ...(line.locationId ? { locationId: line.locationId } : {}), ...(creditNote.customerId ? { customerId: creditNote.customerId } : {}) },
      lines: entryLines,
    } as Omit<Transaction, 'id'>];
  });
}
