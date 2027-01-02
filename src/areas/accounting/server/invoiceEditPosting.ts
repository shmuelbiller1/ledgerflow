import { INVOICE_COGS_TYPE } from '../../../services/invoiceCogs';
import { unitCostMicroCentsOf } from '../../../lib/averageCost';
import type { LedgerPostContext } from '../../../services/ledgerPost/postingCore';
import { samePostingValue } from '../../../server/services/documentChangedMeanwhile';

/** Item wording (description) is not part of the invoice journal; all other item fields are. */
const withoutItemWording = (items: unknown): unknown => Array.isArray(items)
  ? items.map(item => {
    if (!item || typeof item !== 'object') return item;
    const { description: _description, ...rest } = item as Record<string, unknown>;
    return rest;
  })
  : items;

/** The only invoice fields a save may change and still keep its standing ledger entries. */
const NON_JOURNAL_FIELDS = new Set(['dueDate', 'notes', 'paymentTerms']);
/** Document identity, set by the save itself and never part of the journal. */
const IDENTITY_FIELDS = new Set(['id', 'workspaceId']);

/**
 * Whether an invoice update changes only non-journal fields (due date, notes, terms, line wording). Every other
 * changed field—customer, number, deposit, marked-as-paid date, amounts, currency, schedules and so on—reverses and
 * reposts the invoice as main does.
 */
export function invoiceJournalUnchanged(existing: Record<string, unknown>, merged: Record<string, unknown>): boolean {
  for (const key of Object.keys(merged)) {
    if (IDENTITY_FIELDS.has(key)) continue;
    if (samePostingValue(merged[key], existing[key])) continue;
    if (NON_JOURNAL_FIELDS.has(key)) continue;
    if ((key === 'items' || key === 'lines')
      && samePostingValue(withoutItemWording(merged[key]), withoutItemWording(existing[key]))) continue;
    return false;
  }
  for (const key of Object.keys(existing)) {
    if (IDENTITY_FIELDS.has(key)) continue;
    if (!(key in merged)) return false;
  }
  return true;
}

/** A sale booked before its purchase has a zero cost entry; saving it again must take the item's cost now. */
export function invoiceCogsNeedsReprice(docId: string, context: LedgerPostContext): boolean {
  const inventory = new Map((context.inventory || []).map(item => [item.id, item]));
  return (context.transactions || []).some(tx => {
    const meta = tx.metadata as { invoiceId?: string; type?: string; standard?: boolean; inventoryItemId?: string; namedCostMicro?: number | null } | undefined;
    if (meta?.invoiceId !== docId || meta.type !== INVOICE_COGS_TYPE || meta.standard === true) return false;
    if (Math.abs(Number(tx.totalAmountCents) || 0) !== 0) return false;
    if (meta.namedCostMicro !== null && meta.namedCostMicro !== undefined) return false;
    const item = meta.inventoryItemId ? inventory.get(meta.inventoryItemId) : undefined;
    return Boolean(item && unitCostMicroCentsOf(item) > 0);
  });
}
