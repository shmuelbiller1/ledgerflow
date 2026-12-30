/**
 * Money guards for `record.save` / `record.delete` (#822). The browser-role triggers (`lf_asset_accounting_guard`,
 * `lf_inventory_cost_guard`) do not fire for server writes, so the generic record commands repeat their rules here:
 * a field the ledger owns changes only through the command that posts it.
 */
import { HttpError } from '../auth/requestUser';
import type { Firestore, Transaction as DbTransaction } from '../db/firestore';
import { orderProgress } from '../../lib/salesOrders';
import type { Estimate, Invoice } from '../../types';

type Row = Record<string, unknown>;

const ASSET_SERVER_KEYS = [
  'accumulatedDepreciationCents', 'depreciatedThrough', 'lastDepreciationTransactionId', 'disposedOn',
  'disposalProceedsCents', 'disposalGainLossCents', 'disposalTransactionId', 'partialDisposals', 'transfers', 'placedInService',
  'awaitingService', 'fundedDirect',
] as const;
// An active asset is in service (and an in-progress asset may already have accounting history).
// These are the cost basis and depreciation policy/accounting inputs used by depreciation,
// transfer and disposal postings. Edits then have to go through an explicit accounting command,
// never the generic record door; an unposted in-progress registration remains editable before service.
const ASSET_POSTING_INPUTS = [
  'purchaseDate', 'purchasePriceCents', 'salvageValueCents', 'usefulLifeYears', 'usefulLifeMonths', 'depreciationMethod',
  'assetAccountId', 'expenseAccountId', 'accumulatedAccountId', 'costAdditions', 'dimensions',
] as const;
const LOCKED_ESTIMATE = new Set(['accepted', 'converted', 'invoiced']);
// PR-028: amountCents is what the order-limit check reads (ledgerBulkCommit) and milestones carry the
// agreed payment schedule; both are part of the deal an accepted estimate must not change.
const ESTIMATE_DEAL_KEYS = ['status', 'items', 'lines', 'subtotalCents', 'taxCents', 'discountCents', 'totalCents', 'amountCents', 'milestones', 'customerId', 'currency'] as const;
const RECEIVED_PO = new Set(['partially_received', 'received', 'billed', 'closed']);
/** the order a received purchase order may still move in: more receipts, then the bill, then closing */
const PO_STEP: Record<string, number> = { partially_received: 1, received: 2, billed: 3, closed: 4 };
const PO_TERMS_KEYS = ['vendorId', 'currency', 'subtotalCents', 'taxCents', 'totalCents'] as const;
// LN1: a loan's schedule is priced by these, and every entry it posts carries the account ids, currency and
// reference; once an instalment has been recorded, changing them would re-price history the ledger already holds.
const LOAN_TERMS_KEYS = [
  'principalCents', 'annualRate', 'termMonths', 'startDate', 'firstPaymentDate',
  'liabilityAccountId', 'interestAccountId', 'bankAccountId', 'currency', 'reference',
] as const;

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const empty = (v: unknown) => v == null || v === '' || v === 0 || (Array.isArray(v) && v.length === 0);
const num = (v: unknown) => (typeof v === 'number' ? v : Number(v ?? 0)) || 0;
const refused = (message: string, field?: string) =>
  Object.assign(new HttpError(message, 409), { code: 'CONFLICT', ...(field ? { field } : {}) });

export const assetHasAccounting = (r: Row) =>
  num(r.accumulatedDepreciationCents) > 0 || r.status === 'disposed'
  || ASSET_SERVER_KEYS.some((k) => k !== 'accumulatedDepreciationCents' && !empty(r[k]));

/** Throws when the merged row changes something only a ledger command may change. */
export function guardPlainRecordSave(collection: string, existing: Row | undefined, merged: Row, workspace?: unknown): void {
  if (collection === 'assets') {
    if (existing && (existing.status === 'active' || assetHasAccounting(existing))) {
      for (const k of ASSET_POSTING_INPUTS) {
        if (!same(existing[k], merged[k])) {
          throw refused(`The in-service asset field "${k}" changes only through an asset accounting command.`, k);
        }
      }
    }
    for (const k of ASSET_SERVER_KEYS) {
      if (existing ? !same(existing[k], merged[k]) : !empty(merged[k])) {
        throw refused(`The asset field "${k}" changes only through depreciation, disposal or transfer.`, k);
      }
    }
    const was = existing?.status, now = merged.status;
    if (was !== now && (now === 'disposed' || was === 'disposed' || was === 'in_progress')) {
      throw refused('An asset changes to or from disposed only through the disposal command.', 'status');
    }
  } else if (collection === 'inventory') {
    // quantity is always the stock moves' (a create starts at zero); cost is free until there is stock to value
    for (const k of ['quantityAtHand', 'quantityOnHand'] as const) {
      if (existing ? !same(existing[k], merged[k]) : num(merged[k]) !== 0) {
        throw refused(`"${k}" changes only through a stock move or a count.`, k);
      }
    }
    if (existing && (num(existing.quantityAtHand) !== 0 || num(existing.quantityOnHand) !== 0)) {
      // Standard-costed stock is carried in the GL at this value; a plain record save cannot
      // silently change the basis of the next sale without posting the inventory variance.
      if ((workspace as { standardCosting?: { enabled?: boolean } } | undefined)?.standardCosting?.enabled === true
        && !same(existing.standardCostCents, merged.standardCostCents)) {
        throw refused('The standard cost of an item with stock on hand changes only through a posted stock revaluation.', 'standardCostCents');
      }
      for (const k of ['unitCostCents', 'averageCostCents', 'unitCostMicroCents'] as const) {
        if (!same(existing[k], merged[k])) throw refused(`"${k}" of an item with stock on hand changes only through a revaluation.`, k);
      }
      // IT1: an item with stock on hand cannot change its type — switching to 'service' strands the stock
      if (merged.itemType !== undefined && !same(existing.itemType, merged.itemType)) {
        throw refused('"itemType" of an item with stock on hand changes only through a stock move or revaluation.', 'itemType');
      }
    }
  } else if (collection === 'estimates') {
    // an accepted quote is a sales order: shipments and notes still land on it, the deal itself does not change
    if (existing && LOCKED_ESTIMATE.has(String(existing.status ?? ''))) {
      for (const k of ESTIMATE_DEAL_KEYS) {
        if (!same(existing[k], merged[k])) throw refused('An accepted or converted estimate cannot be edited; make a new revision.', k);
      }
    }
  } else if (collection === 'purchaseOrders') {
    if (existing && RECEIVED_PO.has(String(existing.status ?? ''))) guardReceivedPurchaseOrder(existing, merged);
  } else if (collection === 'taxRates') {
    const rate = merged.rate;
    if (rate !== undefined && (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0 || rate > 100)) {
      throw Object.assign(new HttpError('A tax rate must be a number from 0 to 100.', 400), { code: 'INVALID_INPUT', field: 'rate' });
    }
  } else if (collection === 'loans') {
    // LN1: the instalment list belongs to `loan.payment`, which appends one entry per instalment and refuses a
    // duplicate; a generic save must never rewrite, drop or pre-fill it.
    // A supplied value must be the list itself: 'bad' or {} normalises to [] for the comparison below and
    // would slip past on a loan with no payments, then be stored as the "list" (P2). Unset leaves the key
    // absent; a legacy non-array the caller did not touch stays as it is.
    const suppliedMalformed = merged.payments !== undefined && !Array.isArray(merged.payments);
    if (suppliedMalformed && !(existing !== undefined && same(existing.payments, merged.payments))) {
      throw Object.assign(
        new HttpError('A loan\'s payments must be an instalment list; only recording a payment changes it.', 400),
        { code: 'INVALID_INPUT', field: 'payments' },
      );
    }
    const before = Array.isArray(existing?.payments) ? existing.payments : [];
    const after = Array.isArray(merged.payments) ? merged.payments : [];
    if (!same(before, after)) {
      throw refused('A loan\'s payments change only through recording a payment.', 'payments');
    }
    // once an instalment exists the schedule is history: re-pricing it would disagree with what was posted
    if (existing && before.length > 0) {
      for (const k of LOAN_TERMS_KEYS) {
        if (!same(existing[k], merged[k])) throw refused(`The loan's "${k}" cannot change once a payment has been recorded.`, k);
      }
    }
  }
}

type PoLine = { id?: unknown; quantity?: unknown; unitCostCents?: unknown; unitPriceCents?: unknown; receivedQuantity?: unknown };

/** After goods arrive, a purchase order may take more receipts, its bill and its close, but its terms are fixed. */
function guardReceivedPurchaseOrder(existing: Row, merged: Row): void {
  const from = PO_STEP[String(existing.status)] ?? 0;
  const to = PO_STEP[String(merged.status ?? '')] ?? -1;
  if (to < from) throw refused('A purchase order that has received goods cannot go back to an earlier status.', 'status');
  for (const k of PO_TERMS_KEYS) {
    if (!same(existing[k], merged[k])) throw refused('A purchase order that has received goods cannot have its terms edited.', k);
  }
  const before = Array.isArray(existing.items) ? existing.items as PoLine[] : [];
  const after = Array.isArray(merged.items) ? merged.items as PoLine[] : [];
  const linesChanged = before.length !== after.length || before.some((line, i) => {
    const next = after[i];
    const { receivedQuantity: was, ...terms } = line;
    const { receivedQuantity: now, ...nextTerms } = next ?? {};
    return !same(terms, nextTerms) || num(now) < num(was);
  });
  if (linesChanged) throw refused('A purchase order that has received goods can only record further receipts on its lines.', 'items');
}

/** Throws when deleting the row would orphan postings or stock. */
export function guardPlainRecordDelete(collection: string, record: Row): void {
  if (collection === 'assets' && assetHasAccounting(record)) {
    throw refused('An asset with depreciation, a disposal, a transfer or a placed-in-service entry cannot be deleted; dispose of it instead.');
  }
  if (collection === 'inventory' && (num(record.quantityAtHand) !== 0 || num(record.quantityOnHand) !== 0)) {
    throw refused('An item with stock on hand cannot be deleted; move the stock out first.');
  }
  if (collection === 'purchaseOrders' && RECEIVED_PO.has(String(record.status ?? ''))) {
    throw refused('A purchase order that has received goods cannot be deleted.');
  }
}

/** Throws when live money still points at the row: a loan's entries, or a quote's invoices, deposits and deliveries. */
export async function guardMoneyOnRecord(db: Firestore, tx: DbTransaction, collection: string, record: Row, workspaceId: string): Promise<void> {
  if (collection !== 'loans' && collection !== 'estimates') return;
  const rows = async (table: string, field?: string) => {
    const all = db.collection(table).where('workspaceId', '==', workspaceId);
    return (await tx.get(field ? all.where(field, '==', record.id) : all)).docs.map(d => ({ ...d.data(), id: d.id }) as Row);
  };
  // an entry that was taken back leaves nothing behind, and nor does the one that took it back
  const stands = (r: Row) => r.status !== 'void' && !r.reversalEventId && !(r.metadata as Row | undefined)?.isReversal;
  if (collection === 'loans') {
    if ((await rows('transactions', 'metadata.loanId')).some(stands)) throw refused('A loan with money recorded on it cannot be deleted; take back its entries first.');
    return;
  }
  if (orderProgress(record as unknown as Estimate, await rows('invoices') as unknown as Invoice[]).invoices.length) throw refused('A quote that has invoices cannot be deleted; void or delete them first.');
  if ((await rows('payments', 'estimateId')).some(stands)) throw refused('A quote with a deposit cannot be deleted; undo the deposit first.');
  if ((await rows('transactions', 'metadata.orderId')).some(stands)) throw refused('An order with deliveries cannot be deleted; take the deliveries back first.');
}
