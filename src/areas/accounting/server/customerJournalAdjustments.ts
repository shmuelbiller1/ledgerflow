import type { Firestore } from '../../../server/db/firestore';
import { resolveAccountRole } from '../../../lib/accountUtils';
import { isPostable } from '../../../lib/txFilters';
import { toBaseCents } from '../../../server/reports/partyReports';

/**
 * A hand-made journal entry that names a customer and moves Accounts Receivable. It is an adjustment of what
 * the customer owes that no invoice, payment or credit record carries, so the stored customer balance and the
 * ledger count it. Document postings (invoice, payment, credit, refund, write-off) name the same customer but
 * carry a document link, and are counted through their own documents instead.
 */
export interface CustomerJournalAdjustment {
  customerId: string;
  transactionId: string;
  date: string;
  amountCents: number;
}

/** Metadata keys that mark an entry as the posting of a source document (counted through that document). */
export const DOCUMENT_LINK_KEYS = ['invoiceId', 'billId', 'paymentId', 'creditNoteId', 'vendorCreditId', 'refundOfCreditId'] as const;

export function hasDocumentLink(metadata: Record<string, unknown>): boolean {
  if (metadata.type === 'credit-refund' || metadata.type === 'credit-application-transfer' || metadata.type === 'credit-application-fx') return true;
  return DOCUMENT_LINK_KEYS.some(key => typeof metadata[key] === 'string' && metadata[key] !== '');
}

export interface JournalLineSource {
  id: string;
  data: Record<string, unknown>;
}

/** One ledger line's amount in the books' currency: the stored base figure, else converted at the entry's rate. */
export function lineBaseCents(line: Record<string, unknown>, tx: Record<string, unknown>, base: string): number {
  if (typeof line.baseAmountCents === 'number' && Number.isFinite(line.baseAmountCents)) return Math.round(line.baseAmountCents);
  const amount = Number(line.amountCents) || 0;
  const currency = typeof tx.currency === 'string' ? tx.currency : base;
  const rate = typeof tx.exchangeRate === 'number' && tx.exchangeRate > 0 ? tx.exchangeRate : 1;
  return toBaseCents(amount, rate, currency, base);
}

/**
 * The Accounts Receivable effect of every hand-made customer journal in `entries`, grouped per entry. A reversal
 * entry carries no customer of its own: it takes the customer of the entry it reverses. A document posting and a
 * reversal of one are left out, because their documents already carry the amount.
 */
export function customerJournalAdjustments(
  accounts: ReadonlyArray<Record<string, unknown>>,
  entries: ReadonlyArray<JournalLineSource>,
  base: string,
  amountOf: (line: Record<string, unknown>, tx: Record<string, unknown>, base: string) => number = lineBaseCents,
): CustomerJournalAdjustment[] {
  const arAccounts = new Set(accounts.filter(account => resolveAccountRole(account as never) === 'ar').map(account => String(account.id)));
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  const metaOf = (entry: JournalLineSource) => (entry.data.metadata || {}) as Record<string, unknown>;
  const targetOf = (entry: JournalLineSource) => {
    const meta = metaOf(entry);
    return String(meta.reversesTxId || meta.reversalOf || '');
  };
  const documentLinked = (entry: JournalLineSource | undefined): boolean => Boolean(entry && hasDocumentLink(metaOf(entry)));
  const customerOf = (entry: JournalLineSource): string => {
    const meta = metaOf(entry);
    if (typeof meta.customerId === 'string' && meta.customerId) return meta.customerId;
    const target = byId.get(targetOf(entry));
    if (!target || documentLinked(target)) return '';
    const targetMeta = metaOf(target);
    return typeof targetMeta.customerId === 'string' ? targetMeta.customerId : '';
  };
  const out: CustomerJournalAdjustment[] = [];
  for (const entry of entries) {
    if (hasDocumentLink(metaOf(entry))) continue;
    const targetId = targetOf(entry);
    const target = targetId ? byId.get(targetId) : undefined;
    if (targetId && documentLinked(target)) continue;
    if (!isPostable(entry.data as never)) continue;
    const customerId = customerOf(entry);
    if (!customerId) continue;
    const lines = Array.isArray(entry.data.lines) ? entry.data.lines as Array<Record<string, unknown>> : [];
    let cents = 0;
    for (const line of lines) {
      if (!arAccounts.has(String(line.accountId || ''))) continue;
      cents += amountOf(line, entry.data, base);
    }
    if (cents !== 0) out.push({ customerId, transactionId: entry.id, date: String(entry.data.date || '').slice(0, 10), amountCents: Math.round(cents) });
  }
  return out;
}

/** Load the customer journal adjustments of a workspace (or of one customer), for the balance reports. */
export async function loadCustomerJournalAdjustments(
  db: Firestore,
  workspaceId: string,
  base: string,
  customerId?: string,
): Promise<CustomerJournalAdjustment[]> {
  const txQuery = customerId
    ? db.collection('transactions').where('workspaceId', '==', workspaceId).where('metadata.customerId', '==', customerId)
    : db.collection('transactions').where('workspaceId', '==', workspaceId);
  const [accountsSnap, txSnap] = await Promise.all([
    db.collection('chartAccounts').where('workspaceId', '==', workspaceId).get(),
    txQuery.get(),
  ]);
  const entries: JournalLineSource[] = txSnap.docs.map(doc => ({ id: doc.id, data: doc.data() || {} }));
  const known = new Set(entries.map(entry => entry.id));
  const missing = new Set<string>();
  for (const entry of entries) {
    const meta = (entry.data.metadata || {}) as Record<string, unknown>;
    const metaReversal = typeof meta.reversalEventId === 'string' ? meta.reversalEventId : '';
    const topReversal = typeof entry.data.reversalEventId === 'string' ? entry.data.reversalEventId : '';
    for (const reversal of [topReversal, metaReversal]) if (reversal && !known.has(reversal)) missing.add(reversal);
  }
  if (missing.size > 0) {
    const snaps = await Promise.all([...missing].map(id => db.collection('transactions').doc(id).get()));
    for (const snap of snaps) if (snap.exists) entries.push({ id: snap.id, data: snap.data() || {} });
  }
  const accounts = accountsSnap.docs.map(doc => ({ ...(doc.data() || {}), id: doc.id }));
  return customerJournalAdjustments(accounts, entries, base);
}
