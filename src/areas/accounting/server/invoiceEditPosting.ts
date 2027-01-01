import { INVOICE_COGS_TYPE } from '../../../services/invoiceCogs';
import { unitCostMicroCentsOf } from '../../../lib/averageCost';
import { changedJournalInputs } from '../../../services/ledgerPost/documentPostingInputs';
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

/** Whether an invoice update leaves every journal input as it was, except line wording. */
export function invoiceJournalUnchanged(existing: Record<string, unknown>, merged: Record<string, unknown>): boolean {
  const changed = changedJournalInputs(merged, existing, samePostingValue);
  if (changed.length === 0) return true;
  return changed.length === 1 && changed[0] === 'items'
    && samePostingValue(withoutItemWording(merged.items), withoutItemWording(existing.items));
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
